import { describe, it, expect } from 'vitest';
import { moscowDayStart, moscowMonthStart, moscowPeriodId, moscowWeekStart } from './msk-day.js';

describe('границы суток по Москве', () => {
  it('после полуночи МСК день уже новый, хотя в UTC ещё предыдущие сутки', () => {
    // 3 ноября 2026, 00:30 МСК = 2 ноября 21:30 UTC
    const now = new Date('2026-11-02T21:30:00Z');
    expect(moscowDayStart(now).toISOString()).toBe('2026-11-02T21:00:00.000Z');
    expect(moscowMonthStart(now).toISOString()).toBe('2026-10-31T21:00:00.000Z');
  });

  it('за 30 минут до полуночи МСК день ещё вчерашний', () => {
    // 2 ноября 2026, 23:30 МСК = 2 ноября 20:30 UTC
    const now = new Date('2026-11-02T20:30:00Z');
    expect(moscowDayStart(now).toISOString()).toBe('2026-11-01T21:00:00.000Z');
  });
});

describe('неделя и id периода по Москве', () => {
  it('суббота относится к понедельнику той же недели', () => {
    // 12 декабря 2026, 13:00 МСК — суббота
    const now = new Date('2026-12-12T10:00:00Z');
    expect(moscowWeekStart(now).toISOString()).toBe('2026-12-06T21:00:00.000Z');
    expect(moscowPeriodId('day', now)).toBe('2026-12-12');
    expect(moscowPeriodId('week', now)).toBe('2026-12-07');
    expect(moscowPeriodId('month', now)).toBe('2026-12');
  });

  it('в понедельник после полуночи МСК неделя уже новая', () => {
    // 14 декабря 2026, 00:30 МСК
    const now = new Date('2026-12-13T21:30:00Z');
    expect(moscowWeekStart(now).toISOString()).toBe('2026-12-13T21:00:00.000Z');
    expect(moscowPeriodId('week', now)).toBe('2026-12-14');
  });
});
