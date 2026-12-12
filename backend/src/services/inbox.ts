/**
 * Раздел «Сообщения» на сайте.
 * Поддержка — переписка из тикетов. Новости — общие объявления и техработы.
 * Непрочитанное считается от курсора: пока вкладку не открывали, всё новое.
 */

import { prisma } from '../lib/prisma.js';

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

export async function markInboxRead(userId: string, tab: InboxTab) {
  const now = new Date();
  const data = tab === 'support' ? { supportReadAt: now } : { newsReadAt: now };
  await prisma.inboxCursor.upsert({
    where: { userId },
    create: { userId, ...data },
    update: data,
  });
}
