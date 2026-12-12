import { describe, it, expect } from 'vitest';
import {
  creditAlertFromErrors,
  formatProviderText,
  nextBaseline,
  parseGoApiAccount,
  parseOpenRouterCredits,
  parseOpenRouterKey,
  providerAlerts,
  type ProviderSnapshot,
} from './provider-balance.js';

function snapshot(patch: Partial<ProviderSnapshot['openrouter']> = {}, goapi: ProviderSnapshot['goapi'] = { balance: 40, error: null }): ProviderSnapshot {
  return {
    checkedAt: '2026-12-12T04:00:00.000Z',
    openrouter: {
      accountRemainingUsd: 20,
      keyRemainingUsd: null,
      usageUsd: 80,
      periodUsd: { day: 1.5, week: 4, month: 9 },
      trackingSince: { day: '2026-12-11T21:00:00.000Z', week: null, month: null },
      error: null,
      ...patch,
    },
    goapi,
  };
}

describe('разбор ответов провайдеров', () => {
  it('OpenRouter key и credits', () => {
    expect(parseOpenRouterKey({ data: { usage: 12.5, limit_remaining: 3 } })).toEqual({ usage: 12.5, remaining: 3 });
    expect(parseOpenRouterCredits({ data: { total_credits: 50, total_usage: 12.25 } })).toEqual({
      totalCredits: 50,
      totalUsage: 12.25,
    });
    expect(parseOpenRouterKey({ data: { limit: null } })).toEqual({ usage: null, remaining: null });
  });

  it('GoAPI balance из нескольких возможных полей', () => {
    expect(parseGoApiAccount({ data: { balance: 8.5 } })).toBe(8.5);
    expect(parseGoApiAccount({ credit_balance: 15 })).toBe(15);
    expect(parseGoApiAccount({ data: { email: 'a@b.c' } })).toBeNull();
  });
});

describe('расход за период', () => {
  it('первый замер периода даёт ноль и запоминает базу', () => {
    const step = nextBaseline(40, null, '2026-12-12', '2026-12-12T05:00:00.000Z');
    expect(step.spend).toBe(0);
    expect(step.persist).toBe('2026-12-12|40|2026-12-12T05:00:00.000Z');
  });

  it('тот же период считает разницу, новый период начинает заново', () => {
    const same = nextBaseline(42.5, '2026-12-12|40|2026-12-12T05:00:00.000Z', '2026-12-12', '2026-12-12T08:00:00.000Z');
    expect(same.spend).toBe(2.5);
    expect(same.persist).toBeNull();
    const next = nextBaseline(42.5, '2026-12-12|40|2026-12-12T05:00:00.000Z', '2026-12-13', '2026-12-12T21:00:00.000Z');
    expect(next.spend).toBe(0);
    expect(next.persist).toContain('2026-12-13|42.5|');
  });

  it('если расход ключа уменьшился, база сбрасывается', () => {
    const step = nextBaseline(1, '2026-12-12|40|2026-12-12T05:00:00.000Z', '2026-12-12', '2026-12-12T09:00:00.000Z');
    expect(step.spend).toBe(0);
    expect(step.persist).toContain('|1|');
  });
});

describe('уведомление о низком балансе', () => {
  it('молчит, пока остаток выше порога', () => {
    expect(providerAlerts(snapshot())).toEqual([]);
  });

  it('пишет, когда на счёте OpenRouter или GoAPI мало', () => {
    const openrouter = providerAlerts(snapshot({ accountRemainingUsd: 5, keyRemainingUsd: 20 }));
    expect(openrouter.map((alert) => alert.key)).toEqual(['openrouter_low']);
    expect(openrouter[0].text).toContain('$5.00');
    const goapi = providerAlerts(snapshot({}, { balance: 0, error: null }));
    expect(goapi.map((alert) => alert.key)).toEqual(['goapi_low']);
  });

  it('ошибка генерации про кредит становится уведомлением, обычная ошибка — нет', () => {
    expect(creditAlertFromErrors(['timeout while generating'])).toBeNull();
    const alert = creditAlertFromErrors(['GoAPI: Insufficient credit for kling']);
    expect(alert?.key).toBe('provider_credit_error');
    expect(alert?.text).toContain('Insufficient credit');
  });

  it('текст статистики называет остаток и расход периода', () => {
    const text = formatProviderText(snapshot(), 'day');
    expect(text).toContain('на счёте $20.00');
    expect(text).toContain('за период $1.50');
    expect(text).toContain('GoAPI: остаток 40');
  });
});
