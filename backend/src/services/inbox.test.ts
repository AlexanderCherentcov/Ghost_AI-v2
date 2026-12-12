import { describe, it, expect } from 'vitest';
import { escapeTelegramHtml, isInboxTab, maintenanceNotice, noticeTelegramHtml } from './inbox.js';

describe('вкладки сообщений', () => {
  it('принимает только поддержку и новости', () => {
    expect(isInboxTab('support')).toBe(true);
    expect(isInboxTab('news')).toBe(true);
    expect(isInboxTab('mail')).toBe(false);
  });
});

describe('текст техработ', () => {
  it('включение называет срок по Москве', () => {
    const text = maintenanceNotice(true, '2026-12-12T07:00:00.000Z');
    expect(text.title).toBe('Технические работы');
    expect(text.body).toContain('10:00 МСК');
  });

  it('выключение говорит, что всё снова работает', () => {
    const text = maintenanceNotice(false, null);
    expect(text.title).toBe('Технические работы закончились');
    expect(text.body).toContain('обычном режиме');
  });
});

describe('текст рассылки в бота', () => {
  it('заголовок жирный, а символы из текста не становятся разметкой', () => {
    expect(escapeTelegramHtml('a < b & c')).toBe('a &lt; b &amp; c');
    expect(noticeTelegramHtml('Новость', 'Скидка <10%')).toBe('<b>Новость</b>\nСкидка &lt;10%');
  });
});
