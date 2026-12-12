/**
 * Использование по реальным записям, а не по дневным счётчикам на пользователе.
 * std_messages_today и соседние поля обнуляются в полночь и при смене тарифа,
 * поэтому карточка «всегда 0», даже если человек вчера получил ответ.
 * Здесь: ответы чата (Message.provider), генерации (GenerateJob status) и
 * чистое списание Caspers (расход минус возврат за тот же reason).
 */

import { Prisma } from '@prisma/client';
import { prisma } from '../lib/prisma.js';
import { moscowDayStart, moscowMonthStart, moscowWeekStart, type MoscowPeriod } from '../lib/msk-day.js';
import { CHAT_MODELS, IMAGE_MODELS, VIDEO_MODELS } from '../config/models.js';
import { PLAN_KEYS, planAtLeast, type PlanKey } from '../config/plans.js';

export type UsagePeriod = MoscowPeriod;
export type UsageDomain = 'chat' | 'image' | 'video' | 'music' | 'other';

export interface UsageLine {
  id: string;
  label: string;
  domain: UsageDomain;
  answered: number;
  failed: number;
  pending: number;
  caspers: number;
}

export interface DomainStat {
  done: number;
  failed: number;
  pending: number;
  asked: number;
}

export interface UsageReport {
  period: UsagePeriod;
  since: string;
  chatUsers: number | null;
  caspers: number;
  headline: string;
  domains: Record<'chat' | 'image' | 'music' | 'video', DomainStat>;
  lines: UsageLine[];
}

export interface UsageInput {
  period: UsagePeriod;
  since: Date;
  chatAsked: number;
  chatAnswered: number;
  chatUsers: number | null;
  assistantByProvider: { provider: string | null; count: number }[];
  jobs: { modelId: string | null; mode: string; status: string; count: number }[];
  /** Сумма amount за период по reason. Отрицательная — чистое списание. */
  spends: { reason: string; net: number }[];
}

const byId = new Map<string, { label: string; domain: 'chat' | 'image' | 'video' }>();
const byProviderModel = new Map<string, string>();

for (const model of CHAT_MODELS) {
  byId.set(model.id, { label: model.label, domain: 'chat' });
  byProviderModel.set(model.providerModel, model.id);
}
for (const model of IMAGE_MODELS) {
  byId.set(model.id, { label: model.label, domain: 'image' });
  byProviderModel.set(model.providerModel, model.id);
}
for (const model of VIDEO_MODELS) {
  byId.set(model.id, { label: model.label, domain: 'video' });
}

function resolveModel(raw: string | null): { id: string; label: string; domain: UsageDomain } {
  if (!raw) return { id: 'unknown', label: 'Без модели', domain: 'other' };
  if (raw === 'music_generate' || raw === 'music') return { id: 'music', label: 'Музыка', domain: 'music' };
  if (raw === 'lipsync') return { id: 'lipsync', label: 'Синхронизация губ', domain: 'video' };
  if (raw.startsWith('admin_')) return { id: 'admin', label: 'Списание вручную', domain: 'other' };
  const id = byId.has(raw) ? raw : byProviderModel.get(raw);
  if (id) {
    const known = byId.get(id)!;
    return { id, label: known.label, domain: known.domain };
  }
  return { id: raw, label: raw, domain: 'other' };
}

function jobIdentity(job: UsageInput['jobs'][number]): { id: string; label: string; domain: UsageDomain } {
  if (job.mode === 'sound') return resolveModel('music');
  if (job.modelId) return resolveModel(job.modelId);
  if (job.mode === 'vision') return { id: 'image', label: 'Картинка', domain: 'image' };
  if (job.mode === 'reel') return { id: 'video', label: 'Видео', domain: 'video' };
  return { id: job.mode || 'unknown', label: job.mode || 'Без модели', domain: 'other' };
}

function emptyDomain(): DomainStat {
  return { done: 0, failed: 0, pending: 0, asked: 0 };
}

const DOMAIN_ORDER: UsageDomain[] = ['chat', 'image', 'music', 'video', 'other'];

export function foldUsage(input: UsageInput): UsageReport {
  const buckets = new Map<string, UsageLine>();
  const touch = (id: string, label: string, domain: UsageDomain): UsageLine => {
    let row = buckets.get(id);
    if (!row) {
      row = { id, label, domain, answered: 0, failed: 0, pending: 0, caspers: 0 };
      buckets.set(id, row);
    }
    return row;
  };

  for (const row of input.assistantByProvider) {
    const model = resolveModel(row.provider);
    touch(model.id, model.label, model.domain).answered += row.count;
  }

  for (const job of input.jobs) {
    const model = jobIdentity(job);
    const line = touch(model.id, model.label, model.domain);
    if (job.status === 'done') line.answered += job.count;
    else if (job.status === 'failed') line.failed += job.count;
    else if (job.status === 'pending' || job.status === 'processing') line.pending += job.count;
  }

  for (const spend of input.spends) {
    if (spend.net >= 0) continue;
    const model = resolveModel(spend.reason);
    touch(model.id, model.label, model.domain).caspers += -spend.net;
  }

  const lines = [...buckets.values()]
    .filter((line) => line.answered + line.failed + line.pending + line.caspers > 0)
    .sort((a, b) => {
      const domain = DOMAIN_ORDER.indexOf(a.domain) - DOMAIN_ORDER.indexOf(b.domain);
      if (domain !== 0) return domain;
      if (b.caspers !== a.caspers) return b.caspers - a.caspers;
      return b.answered - a.answered;
    });

  const domains = {
    chat: {
      done: input.chatAnswered,
      failed: Math.max(0, input.chatAsked - input.chatAnswered),
      pending: 0,
      asked: input.chatAsked,
    },
    image: emptyDomain(),
    music: emptyDomain(),
    video: emptyDomain(),
  };
  for (const line of lines) {
    if (line.domain !== 'image' && line.domain !== 'music' && line.domain !== 'video') continue;
    const domain = domains[line.domain];
    domain.done += line.answered;
    domain.failed += line.failed;
    domain.pending += line.pending;
    domain.asked += line.answered + line.failed + line.pending;
  }

  const caspers = lines.reduce((sum, line) => sum + line.caspers, 0);
  const report: UsageReport = {
    period: input.period,
    since: input.since.toISOString(),
    chatUsers: input.chatUsers,
    caspers,
    headline: '',
    domains,
    lines,
  };
  report.headline = usageHeadline(report);
  return report;
}

export function usageHeadline(report: UsageReport): string {
  const parts: string[] = [];
  const chat = report.domains.chat;
  if (chat.asked > 0 || chat.done > 0) {
    if (chat.asked === 0) parts.push(`чат: ответов ${chat.done}`);
    else if (chat.failed > 0) parts.push(`чат ${chat.done}/${chat.asked} ответов, без ответа ${chat.failed}`);
    else parts.push(`чат ${chat.done}/${chat.asked} ответов`);
  }
  const labels = { image: 'картинки', music: 'музыка', video: 'видео' } as const;
  for (const key of ['image', 'music', 'video'] as const) {
    const domain = report.domains[key];
    if (domain.done + domain.failed + domain.pending === 0) continue;
    if (domain.failed > 0 && domain.done === 0) parts.push(`${labels[key]}: ошибка ${domain.failed}`);
    else if (domain.failed > 0) parts.push(`${labels[key]}: готово ${domain.done}, ошибок ${domain.failed}`);
    else parts.push(`${labels[key]}: готово ${domain.done}`);
  }
  if (report.caspers > 0) parts.push(`Caspers ${report.caspers}`);
  return parts.length > 0 ? parts.join(' · ') : 'обращений не было';
}

export function parsePeriod(raw: unknown): UsagePeriod {
  return raw === 'week' || raw === 'month' ? raw : 'day';
}

export function periodStart(period: UsagePeriod, now = new Date()): Date {
  if (period === 'week') return moscowWeekStart(now);
  if (period === 'month') return moscowMonthStart(now);
  return moscowDayStart(now);
}

const PERIOD_LABEL: Record<UsagePeriod, string> = {
  day: 'день',
  week: 'неделя',
  month: 'месяц',
};

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function fmtSince(iso: string): string {
  return new Date(iso).toLocaleString('ru', {
    timeZone: 'Europe/Moscow',
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }) + ' МСК';
}

function functionLine(title: string, text: string): string {
  return `${title} — ${text}`;
}

function chatOutcome(stat: DomainStat): string {
  if (stat.asked === 0 && stat.done === 0) return 'не пользовался';
  if (stat.failed === 0) return `ответ получен (${stat.done} из ${Math.max(stat.asked, stat.done)})`;
  if (stat.done === 0) return `без ответа (${stat.asked})`;
  return `частично: ответов ${stat.done} из ${stat.asked}, без ответа ${stat.failed}`;
}

function jobOutcome(stat: DomainStat): string {
  if (stat.done + stat.failed + stat.pending === 0) return 'не пользовался';
  if (stat.failed === 0 && stat.pending === 0) return `готово (${stat.done})`;
  if (stat.done === 0 && stat.pending === 0) return `ошибка (${stat.failed})`;
  const pending = stat.pending > 0 ? `, в работе ${stat.pending}` : '';
  return `готово ${stat.done}, ошибок ${stat.failed}${pending}`;
}

function modelLine(line: UsageLine): string {
  const icon = line.failed > 0 && line.answered === 0 ? '❌'
    : line.failed > 0 ? '⚠️'
    : line.pending > 0 && line.answered === 0 ? '⏳'
    : '✅';
  const bits: string[] = [];
  if (line.answered > 0) bits.push(line.domain === 'chat' ? `ответов ${line.answered}` : `готово ${line.answered}`);
  if (line.failed > 0) bits.push(`ошибок ${line.failed}`);
  if (line.pending > 0) bits.push(`в работе ${line.pending}`);
  if (line.caspers > 0) bits.push(`👻 ${line.caspers}`);
  return `${icon} ${esc(line.label)} — ${bits.join(' · ')}`;
}

export function formatUsageText(report: UsageReport, opts: { scope: 'user' | 'all'; who?: string }): string {
  const who = opts.who ? `\n${esc(opts.who)}` : '';
  const header = `📊 <b>Использование · ${PERIOD_LABEL[report.period]}</b>${who}\nс ${fmtSince(report.since)}`;
  const functions = [
    functionLine('💬 Чат', chatOutcome(report.domains.chat)),
    functionLine('🖼 Картинки', jobOutcome(report.domains.image)),
    functionLine('🎵 Музыка', jobOutcome(report.domains.music)),
    functionLine('🎬 Видео', jobOutcome(report.domains.video)),
  ];

  let body: string;
  if (opts.scope === 'user') {
    body = functions.join('\n');
  } else {
    const used = functions.filter((line) => !line.endsWith('не пользовался'));
    const idle = functions.filter((line) => line.endsWith('не пользовался')).map((line) => line.split(' — ')[0]);
    body = used.length > 0 ? used.join('\n') : 'За период обращений не было.';
    if (idle.length > 0 && used.length > 0) body += `\nНе использовались: ${idle.join(', ')}`;
    if (report.chatUsers !== null && report.domains.chat.asked > 0) {
      body += `\nЛюдей в чате: <b>${report.chatUsers}</b>`;
    }
  }

  const models = report.lines.length > 0
    ? `\n\n<b>Модели</b>\n${report.lines.map(modelLine).join('\n')}`
    : '';
  const caspers = `\n\n👻 <b>Caspers списано:</b> ${report.caspers}`;
  return `${header}\n\n${body}${models}${caspers}`;
}

export function capTelegram(text: string, max = 3800): string {
  if (text.length <= max) return text;
  const cut = text.lastIndexOf('\n', max - 20);
  return text.slice(0, cut > 0 ? cut : max - 20) + '\n…';
}

export interface PlanModel {
  id: string;
  label: string;
}

export interface PlanAccess {
  plan: PlanKey;
  music: boolean;
  chatOpen: PlanModel[];
  chatClosed: PlanModel[];
  imageOpen: PlanModel[];
  imageClosed: PlanModel[];
  videoOpen: PlanModel[];
  videoClosed: PlanModel[];
}

function splitByPlan<T extends { id: string; label: string; minPlan: PlanKey }>(
  models: T[],
  plan: PlanKey,
  domainLocked: boolean,
): { open: PlanModel[]; closed: PlanModel[] } {
  const open: PlanModel[] = [];
  const closed: PlanModel[] = [];
  for (const model of models) {
    const row = { id: model.id, label: model.label };
    if (!domainLocked && planAtLeast(plan, model.minPlan)) open.push(row);
    else closed.push(row);
  }
  return { open, closed };
}

/** Что тариф реально пускает. На FREE картинки, видео и музыка закрыты целиком, даже если в реестре minPlan FREE. */
export function accessForPlan(plan: string): PlanAccess {
  const key: PlanKey = (PLAN_KEYS as readonly string[]).includes(plan) ? plan as PlanKey : 'FREE';
  const locked = key === 'FREE';
  const chat = splitByPlan(CHAT_MODELS, key, false);
  const image = splitByPlan(IMAGE_MODELS, key, locked);
  const video = splitByPlan(VIDEO_MODELS, key, locked);
  return {
    plan: key,
    music: !locked,
    chatOpen: chat.open,
    chatClosed: chat.closed,
    imageOpen: image.open,
    imageClosed: image.closed,
    videoOpen: video.open,
    videoClosed: video.closed,
  };
}

export function formatAccessSummary(access: PlanAccess): string {
  const chat = access.chatOpen.map((model) => model.label).join(', ') || 'нет';
  if (access.plan === 'FREE') return `Чат: ${chat}. Картинки, видео и музыка закрыты.`;
  return `Чат: ${chat}. Картинки: ${access.imageOpen.length}, видео: ${access.videoOpen.length}, музыка: ${access.music ? 'да' : 'нет'}.`;
}

export function formatAccessDetail(access: PlanAccess): string {
  const lines = [`🔓 <b>Открыто на ${access.plan}</b>`];
  lines.push(access.chatClosed.length === 0
    ? `Чат: все (${access.chatOpen.length}) — ${access.chatOpen.map((model) => esc(model.label)).join(', ')}`
    : `Чат: ${access.chatOpen.map((model) => esc(model.label)).join(', ') || 'нет'}`);
  if (access.plan === 'FREE') {
    lines.push('Картинки, видео и музыка на бесплатном тарифе закрыты.');
    return lines.join('\n');
  }
  lines.push(`Картинки: ${access.imageOpen.map((model) => esc(model.label)).join(', ') || 'нет'}`);
  lines.push(`Видео: ${access.videoOpen.map((model) => esc(model.label)).join(', ') || 'нет'}`);
  lines.push(`Музыка: ${access.music ? 'да' : 'нет'}`);
  const closed = [...access.chatClosed, ...access.imageClosed, ...access.videoClosed];
  if (closed.length > 0) lines.push(`🔒 Закрыто: ${closed.map((model) => esc(model.label)).join(', ')}`);
  return lines.join('\n');
}

async function countChatUsers(since: Date): Promise<number> {
  const rows = await prisma.$queryRaw<Array<{ n: number }>>(Prisma.sql`
    SELECT COUNT(DISTINCT "userId")::int AS n
    FROM "Message"
    WHERE "createdAt" >= ${since}
      AND "role" = 'user'
      AND "mode" = 'chat'
  `);
  return Number(rows[0]?.n ?? 0);
}

export async function loadUsage(opts: { period: UsagePeriod; since: Date; userId?: string }): Promise<UsageReport> {
  const user = opts.userId ? { userId: opts.userId } : {};
  const since = { gte: opts.since };
  const [chatAsked, chatAnswered, assistantGroups, jobGroups, spendGroups, chatUsers] = await Promise.all([
    prisma.message.count({ where: { createdAt: since, role: 'user', mode: 'chat', ...user } }),
    prisma.message.count({ where: { createdAt: since, role: 'assistant', mode: 'chat', ...user } }),
    prisma.message.groupBy({
      by: ['provider'],
      where: { createdAt: since, role: 'assistant', mode: 'chat', ...user },
      _count: { _all: true },
      orderBy: { provider: 'asc' },
    }),
    prisma.generateJob.groupBy({
      by: ['modelId', 'mode', 'status'],
      where: { createdAt: since, ...user },
      _count: { _all: true },
      orderBy: { modelId: 'asc' },
    }),
    prisma.casperTransaction.groupBy({
      by: ['reason'],
      where: { createdAt: since, ...user },
      _sum: { amount: true },
      orderBy: { reason: 'asc' },
    }),
    opts.userId ? Promise.resolve(null) : countChatUsers(opts.since),
  ]);

  return foldUsage({
    period: opts.period,
    since: opts.since,
    chatAsked,
    chatAnswered,
    chatUsers,
    assistantByProvider: assistantGroups.map((row) => ({ provider: row.provider, count: row._count._all })),
    jobs: jobGroups.map((row) => ({
      modelId: row.modelId,
      mode: row.mode,
      status: row.status,
      count: row._count._all,
    })),
    spends: spendGroups.map((row) => ({ reason: row.reason, net: row._sum.amount ?? 0 })),
  });
}
