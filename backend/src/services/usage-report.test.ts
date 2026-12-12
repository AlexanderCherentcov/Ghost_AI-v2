import { describe, it, expect } from 'vitest';
import {
  accessForPlan,
  foldUsage,
  formatAccessDetail,
  formatUsageText,
  usageHeadline,
  type UsageInput,
} from './usage-report.js';

function input(patch: Partial<UsageInput> = {}): UsageInput {
  return {
    period: 'day',
    since: new Date('2026-12-11T21:00:00.000Z'),
    chatAsked: 0,
    chatAnswered: 0,
    chatUsers: null,
    assistantByProvider: [],
    jobs: [],
    spends: [],
    ...patch,
  };
}

describe('foldUsage', () => {
  it('пустой период — обращений не было, а не стена нулей', () => {
    const report = foldUsage(input());
    expect(report.headline).toBe('обращений не было');
    expect(report.caspers).toBe(0);
    expect(report.lines).toEqual([]);
  });

  it('показывает модель, которая ответила, и отделяет запрос без ответа', () => {
    const report = foldUsage(input({
      chatAsked: 4,
      chatAnswered: 3,
      chatUsers: 2,
      assistantByProvider: [
        { provider: 'deepseek-v3.2', count: 2 },
        { provider: 'deepseek/deepseek-v3.2', count: 1 },
      ],
      spends: [{ reason: 'deepseek-v3.2', net: -3 }],
    }));
    expect(report.domains.chat).toMatchObject({ done: 3, failed: 1, asked: 4 });
    expect(report.lines).toEqual([
      expect.objectContaining({ id: 'deepseek-v3.2', label: 'DeepSeek V3.2', answered: 3, caspers: 3 }),
    ]);
    expect(usageHeadline(report)).toContain('без ответа 1');
    expect(usageHeadline(report)).toContain('Caspers 3');
  });

  it('возврат Caspers за тот же reason не считается расходом', () => {
    const report = foldUsage(input({
      chatAsked: 1,
      chatAnswered: 0,
      spends: [{ reason: 'gpt-4o', net: 0 }],
      jobs: [{ modelId: 'gpt-image', mode: 'vision', status: 'failed', count: 1 }],
    }));
    expect(report.caspers).toBe(0);
    expect(report.lines.find((line) => line.id === 'gpt-4o')).toBeUndefined();
    expect(report.domains.image).toMatchObject({ done: 0, failed: 1 });
    expect(report.headline).toContain('картинки: ошибка 1');
  });

  it('частичный возврат оставляет чистое списание, музыка и видео разделены', () => {
    const report = foldUsage(input({
      jobs: [
        { modelId: null, mode: 'sound', status: 'done', count: 1 },
        { modelId: 'kling-v2.5', mode: 'reel', status: 'done', count: 1 },
        { modelId: 'kling-v2.5', mode: 'reel', status: 'processing', count: 1 },
      ],
      spends: [
        { reason: 'kling-v2.5', net: -30 },
        { reason: 'music_generate', net: -5 },
        { reason: 'admin_deduct', net: -10 },
        { reason: 'admin_setplan_start', net: 130 },
      ],
    }));
    expect(report.caspers).toBe(45);
    expect(report.domains.music.done).toBe(1);
    expect(report.domains.video).toMatchObject({ done: 1, pending: 1 });
    expect(report.lines.find((line) => line.id === 'admin')?.caspers).toBe(10);
    expect(report.lines.find((line) => line.id === 'admin_setplan_start')).toBeUndefined();
  });
});

describe('текст для Telegram', () => {
  it('у пользователя видны функции без ответа и без стены нулей по моделям', () => {
    const report = foldUsage(input({ chatAsked: 2, chatAnswered: 1, assistantByProvider: [{ provider: 'llama-3.1-fast', count: 1 }] }));
    const text = formatUsageText(report, { scope: 'user', who: 'Анна <script>' });
    expect(text).toContain('Анна &lt;script&gt;');
    expect(text).toContain('без ответа');
    expect(text).toContain('Стандартный чат');
    expect(text).toContain('🎵 Музыка — не пользовался');
    expect(text).not.toContain('<script>');
  });

  it('общая статистика не перечисляет неиспользованные функции как нули', () => {
    const report = foldUsage(input({ chatAsked: 1, chatAnswered: 1, chatUsers: 1, assistantByProvider: [{ provider: 'sonar', count: 1 }] }));
    const text = formatUsageText(report, { scope: 'all' });
    expect(text).toContain('Людей в чате');
    expect(text).toContain('Не использовались:');
    expect(text).not.toContain('🎵 Музыка — не пользовался');
  });
});

describe('модели, открытые тарифом', () => {
  it('FREE: чат открыт, картинки видео и музыка закрыты', () => {
    const access = accessForPlan('FREE');
    expect(access.chatOpen.map((model) => model.id)).toContain('llama-3.1-fast');
    expect(access.imageOpen).toEqual([]);
    expect(access.videoOpen).toEqual([]);
    expect(access.music).toBe(false);
    expect(formatAccessDetail(access)).toContain('закрыты');
  });

  it('START не открывает BASIC-картинки и Sora, PRO открывает Sora', () => {
    const start = accessForPlan('START');
    const pro = accessForPlan('PRO');
    expect(start.music).toBe(true);
    expect(start.imageOpen.map((model) => model.id)).not.toContain('gemini-pro-image');
    expect(start.videoOpen.map((model) => model.id)).not.toContain('sora-2');
    expect(pro.videoOpen.map((model) => model.id)).toContain('sora-2');
    expect(accessForPlan('BASIC').imageOpen.map((model) => model.id)).toContain('gemini-pro-image');
  });
});
