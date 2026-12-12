/**
 * Остаток денег у провайдеров.
 * По каждому запросу мы не храним доллары: OpenRouter отдаёт расход ключа целиком,
 * поэтому «за день / неделю / месяц» — разница с первым замером этого периода.
 * GoAPI — остаток, если их счёт его отдаёт. Падение генерации с текстом про кредит
 * тоже повод написать админам, даже если метод баланса молчит.
 */

import { prisma } from '../lib/prisma.js';
import { redis } from '../lib/redis.js';
import { moscowPeriodId, type MoscowPeriod } from '../lib/msk-day.js';
import { notifyAdmins } from './admin-notify.js';

export const OPENROUTER_LOW_USD = 5;
export const GOAPI_LOW_BALANCE = 5;
const CACHE_KEY = 'provider:snapshot';
const CACHE_TTL_SECONDS = 300;
const ALERT_COOLDOWN_SECONDS = 6 * 3600;
const CREDIT_ERROR_RE = /insufficient|not enough credit|credit not enough|account credit|quota|payment required|\b402\b|billing/i;

export interface PeriodMoney {
  day: number | null;
  week: number | null;
  month: number | null;
}

export interface ProviderSnapshot {
  checkedAt: string;
  openrouter: {
    accountRemainingUsd: number | null;
    keyRemainingUsd: number | null;
    usageUsd: number | null;
    periodUsd: PeriodMoney;
    trackingSince: Record<MoscowPeriod, string | null>;
    error: string | null;
  };
  goapi: {
    balance: number | null;
    error: string | null;
  };
}

export interface BaselineStep {
  spend: number | null;
  since: string | null;
  persist: string | null;
}

export function num(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

export function parseOpenRouterKey(body: unknown): { usage: number | null; remaining: number | null } {
  const data = (body as { data?: unknown } | null)?.data ?? body;
  const record = data as { usage?: unknown; limit_remaining?: unknown } | null;
  return { usage: num(record?.usage), remaining: num(record?.limit_remaining) };
}

export function parseOpenRouterCredits(body: unknown): { totalCredits: number | null; totalUsage: number | null } {
  const data = (body as { data?: unknown } | null)?.data ?? body;
  const record = data as { total_credits?: unknown; total_usage?: unknown } | null;
  return { totalCredits: num(record?.total_credits), totalUsage: num(record?.total_usage) };
}

export function parseGoApiAccount(body: unknown): number | null {
  const data = (body as { data?: unknown } | null)?.data ?? body;
  const record = data as Record<string, unknown> | null;
  if (!record || typeof record !== 'object') return null;
  for (const key of ['balance', 'credits', 'credit', 'credit_balance', 'remaining']) {
    const value = num(record[key]);
    if (value !== null) return value;
  }
  return null;
}

/** stored = "periodId|usage|iso". Новый период или обнуление ключа начинают учёт заново. */
export function nextBaseline(current: number | null, stored: string | null, periodId: string, nowIso: string): BaselineStep {
  if (current === null) return { spend: null, since: null, persist: null };
  if (stored) {
    const [id, usageRaw, iso] = stored.split('|');
    const usage = Number(usageRaw);
    if (id === periodId && Number.isFinite(usage) && current + 0.000_001 >= usage) {
      return {
        spend: Math.round((current - usage) * 10_000) / 10_000,
        since: iso || null,
        persist: null,
      };
    }
  }
  return { spend: 0, since: nowIso, persist: `${periodId}|${current}|${nowIso}` };
}

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function usd(value: number): string {
  return value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export function providerAlerts(snapshot: ProviderSnapshot): { key: string; text: string }[] {
  const alerts: { key: string; text: string }[] = [];
  const account = snapshot.openrouter.accountRemainingUsd;
  const keyLeft = snapshot.openrouter.keyRemainingUsd;
  const lowAccount = account !== null && account <= OPENROUTER_LOW_USD;
  const lowKey = keyLeft !== null && keyLeft <= OPENROUTER_LOW_USD;
  if (lowAccount || lowKey) {
    const bits = [
      account !== null ? `на счёте $${usd(account)}` : null,
      keyLeft !== null ? `лимит ключа $${usd(keyLeft)}` : null,
    ].filter(Boolean);
    alerts.push({
      key: 'openrouter_low',
      text:
        `⚠️ <b>Заканчиваются деньги OpenRouter</b>\n` +
        `Осталось ${bits.join(', ')}.\n` +
        `Чат и картинки перестанут отвечать, когда счёт дойдёт до нуля. Порог уведомления — $${OPENROUTER_LOW_USD}.`,
    });
  }
  if (snapshot.goapi.balance !== null && snapshot.goapi.balance <= GOAPI_LOW_BALANCE) {
    alerts.push({
      key: 'goapi_low',
      text:
        `⚠️ <b>Заканчиваются деньги GoAPI</b>\n` +
        `Остаток: ${snapshot.goapi.balance}.\n` +
        `Видео может перестать генерироваться. Порог уведомления — ${GOAPI_LOW_BALANCE}.`,
    });
  }
  return alerts;
}

export function creditAlertFromErrors(errors: string[]): { key: string; text: string } | null {
  const hit = errors.find((error) => CREDIT_ERROR_RE.test(error));
  if (!hit) return null;
  const snippet = hit.replace(/\s+/g, ' ').slice(0, 180);
  return {
    key: 'provider_credit_error',
    text: `⚠️ <b>Провайдер отклонил генерацию: похоже, на счёте нет денег</b>\n${esc(snippet)}`,
  };
}

export function formatProviderText(snapshot: ProviderSnapshot, period: MoscowPeriod): string {
  const lines = ['💵 <b>Деньги провайдеров</b>'];
  const openrouter = snapshot.openrouter;
  if (openrouter.error && openrouter.usageUsd === null && openrouter.accountRemainingUsd === null && openrouter.keyRemainingUsd === null) {
    lines.push(`OpenRouter: не удалось проверить (${esc(openrouter.error)})`);
  } else {
    const bits: string[] = [];
    if (openrouter.accountRemainingUsd !== null) bits.push(`на счёте $${usd(openrouter.accountRemainingUsd)}`);
    if (openrouter.keyRemainingUsd !== null) bits.push(`лимит ключа $${usd(openrouter.keyRemainingUsd)}`);
    if (openrouter.accountRemainingUsd === null && openrouter.keyRemainingUsd === null) bits.push('лимит не задан');
    if (openrouter.usageUsd !== null) bits.push(`по ключу $${usd(openrouter.usageUsd)}`);
    const periodUsd = openrouter.periodUsd[period];
    if (periodUsd !== null) bits.push(`за период $${usd(periodUsd)}`);
    const since = openrouter.trackingSince[period];
    const sinceText = since
      ? ` (учёт с ${new Date(since).toLocaleString('ru', { timeZone: 'Europe/Moscow', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })} МСК)`
      : '';
    lines.push(`OpenRouter: ${bits.join(' · ')}${sinceText}`);
  }
  if (snapshot.goapi.error && snapshot.goapi.balance === null) {
    lines.push(`GoAPI: не удалось проверить (${esc(snapshot.goapi.error)})`);
  } else if (snapshot.goapi.balance !== null) {
    lines.push(`GoAPI: остаток ${snapshot.goapi.balance}`);
  } else {
    lines.push('GoAPI: баланс не отдаётся');
  }
  lines.push('<i>Расход OpenRouter за период считается с первого замера этих суток, недели или месяца. До замера цифра ноль, остаток на счёте — текущий.</i>');
  return lines.join('\n');
}

async function readJson(url: string, headers: Record<string, string>): Promise<{ status: number; body: unknown }> {
  const response = await fetch(url, { headers, signal: AbortSignal.timeout(8000) });
  const body = await response.json().catch(() => null);
  return { status: response.status, body };
}

async function readOpenRouter(): Promise<ProviderSnapshot['openrouter']> {
  const empty: ProviderSnapshot['openrouter'] = {
    accountRemainingUsd: null,
    keyRemainingUsd: null,
    usageUsd: null,
    periodUsd: { day: null, week: null, month: null },
    trackingSince: { day: null, week: null, month: null },
    error: null,
  };
  const apiKey = process.env.OPENROUTER_API_KEY ?? '';
  if (!apiKey) return { ...empty, error: 'ключ не задан' };
  try {
    const headers = { Authorization: `Bearer ${apiKey}` };
    const [keyRes, creditRes] = await Promise.all([
      readJson('https://openrouter.ai/api/v1/key', headers),
      readJson('https://openrouter.ai/api/v1/credits', headers),
    ]);
    if (keyRes.status === 402) {
      empty.keyRemainingUsd = 0;
      empty.accountRemainingUsd = 0;
    } else if (keyRes.status >= 400 && creditRes.status >= 400) {
      return { ...empty, error: `HTTP ${keyRes.status}` };
    }
    const key = keyRes.status < 400 ? parseOpenRouterKey(keyRes.body) : { usage: null, remaining: null };
    const credits = creditRes.status < 400 ? parseOpenRouterCredits(creditRes.body) : { totalCredits: null, totalUsage: null };
    if (credits.totalCredits !== null && credits.totalUsage !== null) {
      empty.accountRemainingUsd = Math.round((credits.totalCredits - credits.totalUsage) * 10_000) / 10_000;
    }
    empty.keyRemainingUsd = empty.keyRemainingUsd ?? key.remaining;
    empty.usageUsd = credits.totalUsage ?? key.usage;
    if (keyRes.status === 402) empty.keyRemainingUsd = 0;
    return empty;
  } catch {
    return { ...empty, error: 'сеть' };
  }
}

async function readGoApi(): Promise<ProviderSnapshot['goapi']> {
  const apiKey = process.env.GOAPI_API_KEY ?? '';
  if (!apiKey) return { balance: null, error: 'ключ не задан' };
  const headers = { 'x-api-key': apiKey, Accept: 'application/json' };
  let lastError = 'нет метода баланса';
  for (const path of ['/account/info', '/api/v1/account']) {
    try {
      const response = await fetch(`https://api.goapi.ai${path}`, { headers, signal: AbortSignal.timeout(8000) });
      if (response.status === 404) continue;
      if (!response.ok) {
        lastError = `HTTP ${response.status}`;
        continue;
      }
      const balance = parseGoApiAccount(await response.json().catch(() => null));
      return { balance, error: balance === null ? 'в ответе нет остатка' : null };
    } catch {
      return { balance: null, error: 'сеть' };
    }
  }
  return { balance: null, error: lastError };
}

async function applyBaselines(openrouter: ProviderSnapshot['openrouter'], now: Date): Promise<void> {
  if (openrouter.usageUsd === null) return;
  const nowIso = now.toISOString();
  for (const period of ['day', 'week', 'month'] as const) {
    const key = `provider:base:openrouter:${period}`;
    const stored = await redis.get(key).catch(() => null);
    const step = nextBaseline(openrouter.usageUsd, stored, moscowPeriodId(period, now), nowIso);
    if (step.persist) await redis.set(key, step.persist).catch(() => {});
    openrouter.periodUsd[period] = step.spend;
    openrouter.trackingSince[period] = step.since;
  }
}

async function collectProviderSnapshot(now = new Date()): Promise<ProviderSnapshot> {
  const [openrouter, goapi] = await Promise.all([readOpenRouter(), readGoApi()]);
  await applyBaselines(openrouter, now);
  return { checkedAt: now.toISOString(), openrouter, goapi };
}

export async function getProviderSnapshot(): Promise<ProviderSnapshot> {
  try {
    const cached = await redis.get(CACHE_KEY);
    if (cached) return JSON.parse(cached) as ProviderSnapshot;
  } catch { /* снимок соберём заново */ }
  const snapshot = await collectProviderSnapshot();
  await redis.set(CACHE_KEY, JSON.stringify(snapshot), 'EX', CACHE_TTL_SECONDS).catch(() => {});
  return snapshot;
}

export async function refreshProviderSnapshot(): Promise<ProviderSnapshot> {
  const snapshot = await collectProviderSnapshot();
  await redis.set(CACHE_KEY, JSON.stringify(snapshot), 'EX', CACHE_TTL_SECONDS).catch(() => {});
  return snapshot;
}

async function recentCreditAlert(): Promise<{ key: string; text: string } | null> {
  const since = new Date(Date.now() - 2 * 60 * 60 * 1000);
  const jobs = await prisma.generateJob.findMany({
    where: { status: 'failed', updatedAt: { gte: since }, error: { not: null } },
    select: { error: true },
    orderBy: { updatedAt: 'desc' },
    take: 30,
  }).catch(() => []);
  return creditAlertFromErrors(jobs.map((job) => job.error ?? '').filter(Boolean));
}

export async function checkProviderBalances(): Promise<{ key: string; text: string }[]> {
  const snapshot = await refreshProviderSnapshot();
  const alerts = providerAlerts(snapshot);
  const credit = await recentCreditAlert();
  if (credit) alerts.push(credit);
  for (const alert of alerts) {
    const first = await redis.set(`health_alert:${alert.key}`, '1', 'EX', ALERT_COOLDOWN_SECONDS, 'NX').catch(() => null);
    if (first === 'OK') await notifyAdmins(alert.text);
  }
  return alerts;
}
