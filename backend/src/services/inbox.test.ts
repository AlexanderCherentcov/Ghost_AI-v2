import { describe, it, expect } from 'vitest';
import { isInboxTab, maintenanceNotice } from './inbox.js';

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
