/**
 * Раздел «Сообщения» на сайте.
 * Поддержка — переписка из тикетов. Новости — общие объявления и техработы.
 * Непрочитанное считается от курсора: пока вкладку не открывали, всё новое.
 */

import { prisma } from '../lib/prisma.js';
import { callTelegramApi } from '../lib/telegram-api.js';
import { notifyAdmins } from './admin-notify.js';

export type InboxTab = 'support' | 'news';

export function isInboxTab(value: unknown): value is InboxTab {
  return value === 'support' || value === 'news';
}

export function maintenanceNotice(active: boolean, until: string | null): { title: string; body: string } {
  if (!active) {
    return {
      title: 'Технические работы закончились',
      body: 'Сайт и бот снова работают в обычном режиме.',
    };
  }
  const when = until
    ? `Ориентир окончания: ${new Date(until).toLocaleString('ru', {
        timeZone: 'Europe/Moscow',
        day: '2-digit',
        month: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
      })} МСК.`
    : 'Время окончания пока не назначено.';
  return {
    title: 'Технические работы',
    body: `Сейчас идут технические работы. ${when}`,
  };
}

export async function publishNotice(kind: 'news' | 'maintenance', title: string, body: string) {
  return prisma.siteNotice.create({
    data: { kind, title: title.slice(0, 80), body: body.slice(0, 2000) },
  });
}

export async function loadInbox(userId: string) {
  const cursor = await prisma.inboxCursor.findUnique({ where: { userId } });
  const [supportRows, notices, supportUnread, newsUnread] = await Promise.all([
    prisma.supportMessage.findMany({
      where: { ticket: { userId } },
      orderBy: { createdAt: 'desc' },
      take: 80,
      select: { id: true, direction: true, text: true, createdAt: true },
    }),
    prisma.siteNotice.findMany({
      orderBy: { createdAt: 'desc' },
      take: 40,
      select: { id: true, kind: true, title: true, body: true, createdAt: true },
    }),
    prisma.supportMessage.count({
      where: {
        direction: 'OUT',
        ticket: { userId },
        ...(cursor?.supportReadAt ? { createdAt: { gt: cursor.supportReadAt } } : {}),
      },
    }),
    prisma.siteNotice.count({
      where: cursor?.newsReadAt ? { createdAt: { gt: cursor.newsReadAt } } : {},
    }),
  ]);

  return {
    support: supportRows.reverse(),
    notices: notices.reverse(),
    supportUnread,
    newsUnread,
  };
}

export async function inboxSummary(userId: string) {
  const data = await loadInbox(userId);
  return { supportUnread: data.supportUnread, newsUnread: data.newsUnread };
}

export function escapeTelegramHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** Текст для бота GhostLine. Заголовок жирным, тело как есть, без HTML из ввода админа. */
export function noticeTelegramHtml(title: string, body: string): string {
  return `<b>${escapeTelegramHtml(title)}</b>\n${escapeTelegramHtml(body)}`;
}

const BROADCAST_GAP_MS = 40;

export function queueUserBroadcast(title: string, body: string): { queued: boolean; reason?: string } {
  const token = process.env.TELEGRAM_BOT_TOKEN ?? '';
  if (!token) return { queued: false, reason: 'не задан токен бота GhostLine' };
  void deliverUserBroadcast(token, title, body).catch((err: unknown) => {
    const message = err instanceof Error ? err.message : String(err);
    console.error('[Broadcast] failed:', message);
  });
  return { queued: true };
}

async function deliverUserBroadcast(token: string, title: string, body: string): Promise<void> {
  const users = await prisma.user.findMany({
    where: { NOT: { telegramId: null } },
    select: { telegramId: true },
  });
  const ids = users.map((u) => u.telegramId).filter((id): id is string => Boolean(id));
  const text = noticeTelegramHtml(title, body);
  let sent = 0;
  let failed = 0;
  for (const chatId of ids) {
    try {
      await callTelegramApi(token, 'sendMessage', {
        chat_id: chatId,
        text,
        parse_mode: 'HTML',
        disable_web_page_preview: true,
      });
      sent += 1;
    } catch {
      failed += 1;
    }
    await new Promise((resolve) => setTimeout(resolve, BROADCAST_GAP_MS));
  }
  const line = ids.length === 0
    ? 'В бота GhostLine некому отправить: нет пользователей с Telegram.'
    : `В бота GhostLine: отправлено ${sent} из ${ids.length}, не дошло ${failed}.`;
  await notifyAdmins(`📣 <b>Рассылка</b>\n${escapeTelegramHtml(title)}\n${line}`);
}

export async function publishNoticeAndBroadcast(kind: 'news' | 'maintenance', title: string, body: string) {
  const notice = await publishNotice(kind, title, body);
  const telegram = queueUserBroadcast(notice.title, notice.body);
  return { id: notice.id, telegram };
}

export async function markInboxRead(userId: string, tab: InboxTab) {
  const now = new Date();
  const data = tab === 'support' ? { supportReadAt: now } : { newsReadAt: now };
  await prisma.inboxCursor.upsert({
    where: { userId },
    create: { userId, ...data },
    update: data,
  });
}
