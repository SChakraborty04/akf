import { unprocessable } from './errors';

/** 'YYYY-MM-DD' for "now" in the given IANA timezone (default India). */
export function todayInTimezone(timeZone = 'Asia/Kolkata', now = new Date()): string {
  // en-CA formats as YYYY-MM-DD
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

/** YYYY-MM-DD + n days (UTC arithmetic, no DST concerns). */
export function addDays(ymd: string, days: number): string {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

/** Whole-day difference (targetYMD - baseYMD) in UTC calendar days. */
export function diffDaysYMD(targetYMD: string, baseYMD: string): number {
  const [ty, tm, td] = targetYMD.split('-').map(Number);
  const [by, bm, bd] = baseYMD.split('-').map(Number);
  const tUtc = Date.UTC(ty, tm - 1, td);
  const bUtc = Date.UTC(by, bm - 1, bd);
  return Math.round((tUtc - bUtc) / 86400000);
}

/** Returns the Monday ('YYYY-MM-DD') of the calendar week containing `ymd`. */
export function getMondayOfWeekYMD(ymd: string): string {
  const [y, m, d] = ymd.split('-').map(Number);
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay(); // 0=Sun..6=Sat
  const diffToMonday = (dow + 6) % 7;
  return addDays(ymd, -diffToMonday);
}

/**
 * Returns the first Monday ('YYYY-MM-DD') on or after `ymd`.
 * E.g., if cycleStart is Thu 2026-01-01, Week 1 starts Mon 2026-01-05.
 */
export function getFirstMondayOnOrAfterYMD(ymd: string): string {
  const [y, m, d] = ymd.split('-').map(Number);
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  const offset = (1 - dow + 7) % 7;
  return addDays(ymd, offset);
}

export type CycleWeekInfo = {
  weekKey: string;
  weekNumber: number | null;
  isPreCycle: boolean;
  weekStartYMD: string;
  weekEndYMD: string;
};

/**
 * Computes Monday-aligned cycle week number & date range (Mon–Sun) for `ymd`.
 * Week 1 begins on the Monday of `cycleStart` (or the Monday of the earliest
 * transaction in `fallbackDates` when earlier), so no Pre-Cycle bucket is produced.
 */
export function getCycleWeekInfo(
  ymd: string,
  cycleStart?: string | null,
  fallbackDates: string[] = [],
): CycleWeekInfo {
  const isValidYmd = (s?: string | null): s is string => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s);

  const validFallback = fallbackDates.filter(isValidYmd).sort();
  let week1Monday: string;
  if (isValidYmd(cycleStart)) {
    week1Monday = getMondayOfWeekYMD(cycleStart);
    if (validFallback.length > 0) {
      const earliestTxMonday = getMondayOfWeekYMD(validFallback[0]);
      if (earliestTxMonday < week1Monday) week1Monday = earliestTxMonday;
    }
  } else {
    week1Monday = validFallback.length > 0 ? getMondayOfWeekYMD(validFallback[0]) : getMondayOfWeekYMD(ymd);
  }

  const safeYmd = isValidYmd(ymd) ? ymd : week1Monday;
  const weekStartYMD = getMondayOfWeekYMD(safeYmd);
  const weekEndYMD = addDays(weekStartYMD, 6);
  const diff = diffDaysYMD(weekStartYMD, week1Monday);
  const weekNumber = Math.max(1, Math.floor(diff / 7) + 1);

  return {
    weekKey: weekStartYMD,
    weekNumber,
    isPreCycle: false,
    weekStartYMD,
    weekEndYMD,
  };
}

const WEEKDAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'] as const;

/** Returns calendar weekday name ('Monday', 'Tuesday', ...) for 'YYYY-MM-DD' using UTC calendar date. */
export function getWeekdayNameYMD(ymd: string): string {
  const [y, m, d] = ymd.split('-').map(Number);
  return WEEKDAY_NAMES[new Date(Date.UTC(y, m - 1, d)).getUTCDay()] || 'Monday';
}

/** Returns the Monday..Sunday ('YYYY-MM-DD') bounds of the calendar week containing `ymd`. */
export function getWeekRangeYMD(ymd: string): { weekStartYMD: string; weekEndYMD: string } {
  const weekStartYMD = getMondayOfWeekYMD(ymd);
  return { weekStartYMD, weekEndYMD: addDays(weekStartYMD, 6) };
}

/** Standard & maximum weeks per SHG savings/lending cycle before PWA entry locks. */
export const DEFAULT_CYCLE_WEEKS = 50;

/**
 * Computes the effective final calendar week (Mon–Sun) for a cycle,
 * capped at `min(50, durationWeeks)` weeks from `startDate`'s Monday and
 * also honoring any earlier explicit `endDate`.
 */
export function getEffectiveCycleEndWeek(
  startDate: string,
  endDate?: string | null,
  durationWeeks = DEFAULT_CYCLE_WEEKS,
): { weekStartYMD: string; weekEndYMD: string } {
  const safeDuration = Number.isFinite(durationWeeks) && durationWeeks > 0 ? Math.round(durationWeeks) : DEFAULT_CYCLE_WEEKS;
  const cappedWeeks = Math.min(DEFAULT_CYCLE_WEEKS, Math.max(1, safeDuration));
  const week1Monday = getMondayOfWeekYMD(startDate);
  const capEndDate = addDays(week1Monday, cappedWeeks * 7 - 1);
  const capWeek = getWeekRangeYMD(capEndDate);
  if (endDate && /^\d{4}-\d{2}-\d{2}$/.test(endDate)) {
    const explicitWeek = getWeekRangeYMD(endDate);
    if (explicitWeek.weekEndYMD < capWeek.weekEndYMD) {
      return explicitWeek;
    }
  }
  return capWeek;
}

/** Whole weeks (1-based, Monday-aligned) elapsed in a cycle as of `today`, clamped to [0, durationWeeks]. */
export function currentCycleWeek(startDate: string, durationWeeks: number, today: string): number {
  if (/^\d{4}-\d{2}-\d{2}$/.test(startDate) && today < getMondayOfWeekYMD(startDate)) {
    return 0;
  }
  const info = getCycleWeekInfo(today, startDate);
  return Math.min(durationWeeks, info.weekNumber ?? 1);
}

/**
 * Transactions may be back-dated (the PWA lets the operator pick any date, and
 * offline entries sync later) but not meaningfully future-dated. One day of
 * slack covers device clocks that are ahead of the server timezone.
 */
export function assertDateAllowed(date: string, today: string): void {
  if (date > addDays(today, 1)) {
    throw unprocessable('Date cannot be in the future', 'FUTURE_DATE', { date, today });
  }
}
