// Границы «сегодня» и «этот месяц» для админской статистики.
// Раньше брался локальный полночь процесса (в Docker это UTC), а остальной
// админ-бот показывает время по Москве. Из-за этого «новых сегодня» и «чат
// сегодня» расходились с тем днём, который админ видит в уведомлениях.
// Москва без перехода на летнее время, постоянный UTC+3.

const MSK = 'Europe/Moscow';

function moscowDateParts(now: Date): { year: string; month: string; day: string } {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: MSK,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  return { year: get('year'), month: get('month'), day: get('day') };
}

export function moscowDayStart(now: Date): Date {
  const { year, month, day } = moscowDateParts(now);
  return new Date(`${year}-${month}-${day}T00:00:00+03:00`);
}

export function moscowMonthStart(now: Date): Date {
  const { year, month } = moscowDateParts(now);
  return new Date(`${year}-${month}-01T00:00:00+03:00`);
}

/** Понедельник 00:00 МСК той недели, в которую попадает now. */
export function moscowWeekStart(now: Date): Date {
  const start = moscowDayStart(now);
  const weekday = new Intl.DateTimeFormat('en-US', { timeZone: MSK, weekday: 'short' }).format(now);
  const index: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  const sinceMonday = (index[weekday] ?? 1) === 0 ? 6 : (index[weekday] ?? 1) - 1;
  return new Date(start.getTime() - sinceMonday * 24 * 60 * 60 * 1000);
}

export function moscowYmd(now: Date): string {
  const { year, month, day } = moscowDateParts(now);
  return `${year}-${month}-${day}`;
}

export type MoscowPeriod = 'day' | 'week' | 'month';

/** Стабильный id периода для снимков баланса: день, понедельник недели, месяц. */
export function moscowPeriodId(period: MoscowPeriod, now: Date): string {
  if (period === 'month') {
    const { year, month } = moscowDateParts(now);
    return `${year}-${month}`;
  }
  if (period === 'week') return moscowYmd(moscowWeekStart(now));
  return moscowYmd(now);
}
