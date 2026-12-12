// Кнопки карточки пользователя в группе поддержки.
// Карточку шлёт support-бот, поэтому нажатия приходят сюда, а не в admin-bot.
// Сами действия — те же /admin/* ручки, секрет админ-бота уже есть в env.
import { InlineKeyboard, type Bot } from 'grammy';
import { api } from './lib/admin-api.js';
import { fmtUser } from './lib/admin-format.js';
import { planKb, usageKb, type StatsPeriod } from './lib/admin-keyboards.js';
import { apiErrorMessage } from './lib/error-message.js';

const ADMIN_IDS = new Set(
  (process.env.ADMIN_IDS ?? '').split(',').map((s) => s.trim()).filter(Boolean),
);

function isAdmin(ctx: { from?: { id?: number } }): boolean {
  return ADMIN_IDS.has(String(ctx.from?.id ?? ''));
}

function cardKb(userId: string): InlineKeyboard {
  return new InlineKeyboard()
    .text('📦 Изменить план', `plan_menu:${userId}`)
    .text('🔄 Сбросить лимиты', `rl:${userId}`)
    .row()
    .text('➕ Caspers', `caspers_add:${userId}`)
    .text('➖ Caspers', `caspers_sub:${userId}`)
    .row()
    .text('🚫 Бан', `ban:${userId}`)
    .text('✅ Разбан', `unban:${userId}`)
    .row()
    .text('📅 День', `usg:day:${userId}`)
    .text('📅 Неделя', `usg:week:${userId}`)
    .text('📅 Месяц', `usg:month:${userId}`);
}

function casperKb(userId: string, mode: 'add' | 'sub'): InlineKeyboard {
  const prefix = mode === 'add' ? 'cadd' : 'csub';
  const kb = new InlineKeyboard();
  for (const amount of [50, 130, 500]) {
    kb.text(`${mode === 'add' ? '+' : '−'}${amount}`, `${prefix}:${userId}:${amount}`);
  }
  return kb.row().text('⬅ Назад', `u:${userId}`);
}

async function showCard(ctx: any, userId: string): Promise<void> {
  const { data } = await api.get(`/users/${encodeURIComponent(userId)}`);
  await ctx.editMessageText(fmtUser(data), { parse_mode: 'HTML', reply_markup: cardKb(userId) });
}

export function registerUserCardHandlers(bot: Bot): void {
  bot.callbackQuery(/^plan_menu:(.+)$/, async (ctx) => {
    if (!isAdmin(ctx)) { await ctx.answerCallbackQuery({ text: 'Нет доступа', show_alert: true }); return; }
    await ctx.answerCallbackQuery();
    await ctx.editMessageText(`📦 Выберите план для <code>${ctx.match[1]}</code>:`, {
      parse_mode: 'HTML',
      reply_markup: planKb(ctx.match[1]),
    });
  });

  bot.callbackQuery(/^sp:(.+):([A-Z_]+)$/, async (ctx) => {
    if (!isAdmin(ctx)) { await ctx.answerCallbackQuery({ text: 'Нет доступа', show_alert: true }); return; }
    const [, userId, plan] = ctx.match;
    await ctx.answerCallbackQuery(`Устанавливаю ${plan}...`);
    try {
      await api.post('/setplan', { userId, plan });
      await showCard(ctx, userId);
    } catch (err) {
      await ctx.reply(`❌ Ошибка установки плана: ${apiErrorMessage(err).slice(0, 300)}`);
    }
  });

  bot.callbackQuery(/^usg:(day|week|month):(.+)$/, async (ctx) => {
    if (!isAdmin(ctx)) { await ctx.answerCallbackQuery({ text: 'Нет доступа', show_alert: true }); return; }
    await ctx.answerCallbackQuery();
    const period = ctx.match[1] as StatsPeriod;
    const userId = ctx.match[2];
    try {
      const { data } = await api.get(`/users/${encodeURIComponent(userId)}/usage`, { params: { period } });
      await ctx.editMessageText(data.text, { parse_mode: 'HTML', reply_markup: usageKb(userId, period) });
    } catch (err) {
      const msg = apiErrorMessage(err);
      if (String(msg).includes('message is not modified')) return;
      await ctx.reply(`❌ ${msg.slice(0, 300)}`);
    }
  });

  bot.callbackQuery(/^u:(.+)$/, async (ctx) => {
    if (!isAdmin(ctx)) { await ctx.answerCallbackQuery({ text: 'Нет доступа', show_alert: true }); return; }
    await ctx.answerCallbackQuery();
    try {
      await showCard(ctx, ctx.match[1]);
    } catch (err) {
      await ctx.reply(`❌ ${apiErrorMessage(err).slice(0, 300)}`);
    }
  });

  bot.callbackQuery(/^rl:(.+)$/, async (ctx) => {
    if (!isAdmin(ctx)) { await ctx.answerCallbackQuery({ text: 'Нет доступа', show_alert: true }); return; }
    const userId = ctx.match[1];
    await ctx.answerCallbackQuery('Сбрасываю...');
    try {
      await api.post('/resetlimits', { userId });
      await showCard(ctx, userId);
    } catch (err) {
      await ctx.reply(`❌ Ошибка сброса: ${apiErrorMessage(err).slice(0, 300)}`);
    }
  });

  bot.callbackQuery(/^ban:(.+)$/, async (ctx) => {
    if (!isAdmin(ctx)) { await ctx.answerCallbackQuery({ text: 'Нет доступа', show_alert: true }); return; }
    await ctx.answerCallbackQuery();
    const userId = ctx.match[1];
    await ctx.editMessageText(
      `⚠️ <b>Подтвердить бан?</b>\n\n<code>${userId}</code>`,
      {
        parse_mode: 'HTML',
        reply_markup: new InlineKeyboard()
          .text('✅ Забанить', `ban_yes:${userId}`)
          .text('❌ Отмена', `u:${userId}`),
      },
    );
  });

  bot.callbackQuery(/^ban_yes:(.+)$/, async (ctx) => {
    if (!isAdmin(ctx)) { await ctx.answerCallbackQuery({ text: 'Нет доступа', show_alert: true }); return; }
    const userId = ctx.match[1];
    await ctx.answerCallbackQuery('Баню...');
    try {
      await api.post('/ban', { userId });
      await showCard(ctx, userId);
    } catch (err) {
      await ctx.reply(`❌ ${apiErrorMessage(err).slice(0, 200)}`);
    }
  });

  bot.callbackQuery(/^unban:(.+)$/, async (ctx) => {
    if (!isAdmin(ctx)) { await ctx.answerCallbackQuery({ text: 'Нет доступа', show_alert: true }); return; }
    const userId = ctx.match[1];
    await ctx.answerCallbackQuery('Разбаниваю...');
    try {
      await api.post('/ban', { userId, unban: true });
      await showCard(ctx, userId);
    } catch (err) {
      await ctx.reply(`❌ ${apiErrorMessage(err).slice(0, 200)}`);
    }
  });

  bot.callbackQuery(/^caspers_add:(.+)$/, async (ctx) => {
    if (!isAdmin(ctx)) { await ctx.answerCallbackQuery({ text: 'Нет доступа', show_alert: true }); return; }
    await ctx.answerCallbackQuery();
    await ctx.editMessageReplyMarkup({ reply_markup: casperKb(ctx.match[1], 'add') });
  });

  bot.callbackQuery(/^caspers_sub:(.+)$/, async (ctx) => {
    if (!isAdmin(ctx)) { await ctx.answerCallbackQuery({ text: 'Нет доступа', show_alert: true }); return; }
    await ctx.answerCallbackQuery();
    await ctx.editMessageReplyMarkup({ reply_markup: casperKb(ctx.match[1], 'sub') });
  });

  bot.callbackQuery(/^cadd:(.+):(\d+)$/, async (ctx) => {
    if (!isAdmin(ctx)) { await ctx.answerCallbackQuery({ text: 'Нет доступа', show_alert: true }); return; }
    const [, userId, raw] = ctx.match;
    const amount = Number(raw);
    await ctx.answerCallbackQuery(`+${amount}`);
    try {
      await api.post('/addcaspers', { userId, amount });
      await showCard(ctx, userId);
    } catch (err) {
      await ctx.reply(`❌ ${apiErrorMessage(err).slice(0, 200)}`);
    }
  });

  bot.callbackQuery(/^csub:(.+):(\d+)$/, async (ctx) => {
    if (!isAdmin(ctx)) { await ctx.answerCallbackQuery({ text: 'Нет доступа', show_alert: true }); return; }
    const [, userId, raw] = ctx.match;
    const amount = Number(raw);
    await ctx.answerCallbackQuery(`−${amount}`);
    try {
      await api.post('/subcaspers', { userId, amount });
      await showCard(ctx, userId);
    } catch (err) {
      await ctx.reply(`❌ ${apiErrorMessage(err).slice(0, 200)}`);
    }
  });
}
