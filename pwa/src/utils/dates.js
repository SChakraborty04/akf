/**
 * Date helpers for SHG meeting-day constraints and local YYYY-MM-DD formatting.
 */

const WEEKDAY_MAP = {
  sunday: 0,
  sun: 0,
  sundays: 0,
  रविवार: 0,
  monday: 1,
  mon: 1,
  mondays: 1,
  सोमवार: 1,
  tuesday: 2,
  tue: 2,
  tues: 2,
  tuesdays: 2,
  मंगलवार: 2,
  wednesday: 3,
  wed: 3,
  wednesdays: 3,
  बुधवार: 3,
  thursday: 4,
  thu: 4,
  thur: 4,
  thurs: 4,
  thursdays: 4,
  गुरुवार: 4,
  बृहस्पतिवार: 4,
  friday: 5,
  fri: 5,
  fridays: 5,
  शुक्रवार: 5,
  saturday: 6,
  sat: 6,
  saturdays: 6,
  शनिवार: 6,
};

export const WEEKDAY_NAMES_EN = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
];

export const WEEKDAY_NAMES_HI = [
  'रविवार',
  'सोमवार',
  'मंगलवार',
  'बुधवार',
  'गुरुवार',
  'शुक्रवार',
  'शनिवार',
];

/**
 * Returns local calendar date as 'YYYY-MM-DD'.
 */
export function getLocalTodayYMD(now = new Date()) {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function formatLocalYMD(year, monthIndex0, day) {
  const m = String(monthIndex0 + 1).padStart(2, '0');
  const d = String(day).padStart(2, '0');
  return `${year}-${m}-${d}`;
}

/**
 * Parses 'YYYY-MM-DD' into a local Date (midnight local time), or null if invalid.
 */
export function parseYMD(ymd) {
  if (typeof ymd !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(ymd)) return null;
  const [y, m, d] = ymd.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  if (dt.getFullYear() !== y || dt.getMonth() !== m - 1 || dt.getDate() !== d) {
    return null;
  }
  return dt;
}

/**
 * Maps groupProfile.meetingDay (e.g. 'Monday', 'Friday') to JS weekday index 0..6,
 * or null when not constrained to a specific weekday (e.g. 'Weekly').
 */
export function parseMeetingWeekday(meetingDay) {
  if (!meetingDay || typeof meetingDay !== 'string') return null;
  const normalized = meetingDay.trim().toLowerCase();
  if (normalized in WEEKDAY_MAP) {
    return WEEKDAY_MAP[normalized];
  }
  return null;
}

/**
 * Returns localized weekday label for a meeting day string, or null if flexible.
 */
export function getMeetingDayLabel(meetingDay, language = 'en') {
  const idx = parseMeetingWeekday(meetingDay);
  if (idx === null) return null;
  return language === 'hi' ? WEEKDAY_NAMES_HI[idx] : WEEKDAY_NAMES_EN[idx];
}

/**
 * Builds a Set of week-start ('YYYY-MM-DD' Monday) keys that already have a
 * non-rejected deposit recorded. Used to enforce 1 deposit meeting per week.
 */
export function getDepositedWeekKeySet(deposits = []) {
  const set = new Set();
  for (const d of deposits || []) {
    if (!d?.date || d.approvalStatus === 'rejected') continue;
    set.add(getMondayOfWeekYMD(d.date));
  }
  return set;
}

export const DEFAULT_CYCLE_WEEKS = 50;

/**
 * Checks whether a YYYY-MM-DD date falls within the Mon-Sun week of cycleEnd.
 */
export function getCycleEndWeekBounds(cycleEnd) {
  if (!parseYMD(cycleEnd)) return null;
  const weekStartYMD = getMondayOfWeekYMD(cycleEnd);
  return { weekStartYMD, weekEndYMD: addDaysYMD(weekStartYMD, 6) };
}

/**
 * Resolves the effective cycle end week (Mon-Sun), capped at DEFAULT_CYCLE_WEEKS (50 weeks)
 * from the Monday of cycleStart's week, while honoring any earlier explicit cycleEnd.
 */
export function getEffectiveCycleEndWeek(cycleStart, cycleEnd, durationWeeks = DEFAULT_CYCLE_WEEKS) {
  const parsedDuration = Math.round(Number(durationWeeks));
  const cappedWeeks =
    Number.isFinite(parsedDuration) && parsedDuration >= 1
      ? Math.min(DEFAULT_CYCLE_WEEKS, parsedDuration)
      : DEFAULT_CYCLE_WEEKS;

  if (parseYMD(cycleStart)) {
    const week1Monday = getMondayOfWeekYMD(cycleStart);
    const cappedWeekStartYMD = addDaysYMD(week1Monday, (cappedWeeks - 1) * 7);
    const cappedWeekEndYMD = addDaysYMD(cappedWeekStartYMD, 6);

    const explicitEndWeek = getCycleEndWeekBounds(cycleEnd);
    if (explicitEndWeek && explicitEndWeek.weekStartYMD < cappedWeekStartYMD) {
      return explicitEndWeek;
    }
    return { weekStartYMD: cappedWeekStartYMD, weekEndYMD: cappedWeekEndYMD };
  }

  return getCycleEndWeekBounds(cycleEnd);
}

/**
 * Computes live cycle-end week, deposit-pause, and post-Week-50 entry lock state
 * from API cycle flags or local cycle bounds/deposits.
 */
export function getCycleEndState(groupProfile, deposits = [], todayYMD = getLocalTodayYMD()) {
  const cycle = groupProfile?.cycle;
  const cycleStart = cycle?.startDate || groupProfile?.cycleStart || null;
  const cycleEnd = cycle?.endDate || groupProfile?.cycleEnd || null;
  const durationWeeks = cycle?.durationWeeks || groupProfile?.cycleWeek || DEFAULT_CYCLE_WEEKS;
  const endWeek = getEffectiveCycleEndWeek(cycleStart, cycleEnd, durationWeeks);

  const hasCycleEndDepositLocal = Boolean(
    endWeek &&
      (deposits || []).some(
        (d) =>
          d?.date &&
          d.approvalStatus !== 'rejected' &&
          d.date >= endWeek.weekStartYMD &&
          d.date <= endWeek.weekEndYMD,
      ),
  );
  const isPastCycleEnd = Boolean(
    cycle?.isPastCycleEnd || (endWeek && todayYMD > endWeek.weekEndYMD),
  );
  const entryDisabled = Boolean(cycle?.pwaEntryDisabled || isPastCycleEnd);
  const hasCycleEndDeposit = Boolean(cycle?.hasCycleEndDeposit || hasCycleEndDepositLocal);
  const isCycleEndWeek = Boolean(
    !isPastCycleEnd &&
      (cycle?.isCycleEndWeek ||
        (endWeek && todayYMD >= endWeek.weekStartYMD && todayYMD <= endWeek.weekEndYMD)),
  );
  const depositsPaused = Boolean(
    cycle?.depositsPaused ||
      isPastCycleEnd ||
      (endWeek && todayYMD >= endWeek.weekStartYMD && hasCycleEndDeposit),
  );

  return {
    cycleEnd: endWeek?.weekEndYMD ?? cycleEnd,
    endWeekStart: endWeek?.weekStartYMD ?? null,
    endWeekEnd: endWeek?.weekEndYMD ?? null,
    isCycleEndWeek,
    isPastCycleEnd,
    entryDisabled,
    hasCycleEndDeposit,
    depositsPaused,
  };
}

/**
 * Validates whether `ymd` is allowed for recording a transaction:
 * 1. Must be a valid 'YYYY-MM-DD' date
 * 2. Must not be past the 50-week cycle limit (`entryDisabled` or `ymd > maxAllowedDate`)
 * 3. Must not be in the future (ymd <= todayYMD)
 * 4. Flexible weekly meeting: any non-future day in the week is open if a holiday/postponement
 *    moved the meeting away from the usual weekday.
 * 5. For deposit mode: enforces at most ONE deposit per calendar week (Mon-Sun),
 *    and blocks all deposits once the cycle-end week deposit has been submitted.
 */
export function isDateAllowedForMeeting(
  ymd,
  meetingDay,
  todayYMD = getLocalTodayYMD(),
  options = {},
) {
  const {
    mode = 'deposit',
    depositedWeeks = null,
    depositsPaused = false,
    entryDisabled = false,
    maxAllowedDate = null,
  } = options;

  const dt = parseYMD(ymd);
  if (!dt) return { allowed: false, reason: 'invalid' };
  if (entryDisabled) return { allowed: false, reason: 'cycleEnded' };
  if (ymd > todayYMD) return { allowed: false, reason: 'future' };
  if (maxAllowedDate && ymd > maxAllowedDate) {
    return { allowed: false, reason: 'cycleEnded' };
  }

  if (mode === 'deposit') {
    if (depositsPaused) {
      return { allowed: false, reason: 'depositsPaused' };
    }
    if (depositedWeeks && depositedWeeks.has(getMondayOfWeekYMD(ymd))) {
      return { allowed: false, reason: 'weekAlreadyDeposited' };
    }
  }

  return { allowed: true };
}

/**
 * Returns the most recent allowed meeting date <= todayYMD (and <= maxAllowedDate if set).
 * Prefers today's date when the current week is open for deposits, or the scheduled
 * meeting day / today when recording loans/repayments.
 */
export function getLatestAllowedMeetingDate(
  meetingDay,
  todayYMD = getLocalTodayYMD(),
  options = {},
) {
  const { mode = 'deposit', depositedWeeks = null, maxAllowedDate = null } = options;
  const upperBound =
    maxAllowedDate && maxAllowedDate < todayYMD ? maxAllowedDate : todayYMD;
  const currentWeekStart = getMondayOfWeekYMD(upperBound);

  // If current week doesn't already have a deposit (or not deposit mode), default to upperBound
  // so postponed meetings within the current week can be entered right away.
  if (mode !== 'deposit' || !depositedWeeks || !depositedWeeks.has(currentWeekStart)) {
    return upperBound;
  }

  // Otherwise step back week-by-week to find the latest un-deposited week's meeting day (max 12 weeks)
  const targetWeekday = parseMeetingWeekday(meetingDay);
  for (let w = 1; w <= 12; w++) {
    const wkMon = addDaysYMD(currentWeekStart, -w * 7);
    if (!depositedWeeks.has(wkMon)) {
      if (targetWeekday !== null) {
        const offset = (targetWeekday - 1 + 7) % 7;
        const candidate = addDaysYMD(wkMon, offset);
        if (candidate <= upperBound) return candidate;
      }
      return wkMon;
    }
  }
  return upperBound;
}

/**
 * Adds `days` to a 'YYYY-MM-DD' string using UTC calendar arithmetic.
 */
export function addDaysYMD(ymd, days) {
  const dt = parseYMD(ymd);
  if (!dt) return ymd;
  const utc = Date.UTC(dt.getFullYear(), dt.getMonth(), dt.getDate() + days);
  return new Date(utc).toISOString().slice(0, 10);
}

/**
 * Whole-day difference (targetYMD - baseYMD).
 */
export function diffDaysYMD(targetYMD, baseYMD) {
  const t = parseYMD(targetYMD);
  const b = parseYMD(baseYMD);
  if (!t || !b) return 0;
  const tUtc = Date.UTC(t.getFullYear(), t.getMonth(), t.getDate());
  const bUtc = Date.UTC(b.getFullYear(), b.getMonth(), b.getDate());
  return Math.round((tUtc - bUtc) / 86400000);
}

/**
 * Returns the Monday ('YYYY-MM-DD') of the week containing `ymd`.
 */
export function getMondayOfWeekYMD(ymd) {
  const dt = parseYMD(ymd) || new Date();
  const diffToMon = (dt.getDay() + 6) % 7;
  return addDaysYMD(getLocalTodayYMD(dt), -diffToMon);
}

/**
 * Returns the Monday ('YYYY-MM-DD') on or after `ymd`.
 * For example, if cycleStart is Thu 2026-01-01, Week 1 starts Mon 2026-01-05.
 */
export function getFirstMondayOnOrAfterYMD(ymd) {
  const dt = parseYMD(ymd);
  if (!dt) return getMondayOfWeekYMD(getLocalTodayYMD());
  const offset = (1 - dt.getDay() + 7) % 7;
  return addDaysYMD(ymd, offset);
}

/**
 * Resolves the Week-1 Monday anchor date:
 * prefers Monday of group cycleStart's week, or the earliest transaction week Monday
 * if transactions pre-date cycleStart, otherwise Monday of today.
 */
export function resolveCycleAnchorDate(cycleStart, fallbackDates = []) {
  const validDates = fallbackDates.filter((d) => Boolean(parseYMD(d))).sort();
  if (parseYMD(cycleStart)) {
    const startMonday = getMondayOfWeekYMD(cycleStart);
    if (validDates.length > 0) {
      const earliestMonday = getMondayOfWeekYMD(validDates[0]);
      if (earliestMonday < startMonday) return earliestMonday;
    }
    return startMonday;
  }
  if (validDates.length > 0) {
    return getMondayOfWeekYMD(validDates[0]);
  }
  return getMondayOfWeekYMD(getLocalTodayYMD());
}

/**
 * Computes Monday-aligned cycle week number and date range for a given 'YYYY-MM-DD' date.
 * Always produces 1-based week numbers (never Pre-Cycle).
 */
export function getWeekInfoForDate(ymd, cycleStart, fallbackDates = []) {
  const allFallback = parseYMD(ymd) ? [...fallbackDates, ymd] : fallbackDates;
  const week1Monday = resolveCycleAnchorDate(cycleStart, allFallback);
  const safeYmd = parseYMD(ymd) ? ymd : week1Monday;
  const weekStartYMD = getMondayOfWeekYMD(safeYmd);
  const weekEndYMD = addDaysYMD(weekStartYMD, 6);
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

/**
 * Formats a compact readable date range for a week, e.g. "5–11 Jan 2026" or "26 Jan – 1 Feb 2026".
 */
export function formatWeekDateRange(startYMD, endYMD, locale = 'en') {
  const s = parseYMD(startYMD);
  const e = parseYMD(endYMD);
  if (!s || !e) return startYMD || '';

  const loc = locale === 'hi' ? 'hi-IN' : 'en-IN';
  const sameYear = s.getFullYear() === e.getFullYear();
  const sameMonth = sameYear && s.getMonth() === e.getMonth();

  if (sameMonth) {
    const monthYear = e.toLocaleDateString(loc, { month: 'short', year: 'numeric' });
    return `${s.getDate()}–${e.getDate()} ${monthYear}`;
  }
  if (sameYear) {
    const sPart = s.toLocaleDateString(loc, { day: 'numeric', month: 'short' });
    const ePart = e.toLocaleDateString(loc, { day: 'numeric', month: 'short', year: 'numeric' });
    return `${sPart} – ${ePart}`;
  }
  const sPart = s.toLocaleDateString(loc, { day: 'numeric', month: 'short', year: 'numeric' });
  const ePart = e.toLocaleDateString(loc, { day: 'numeric', month: 'short', year: 'numeric' });
  return `${sPart} – ${ePart}`;
}

/**
 * Formats a short single date for compact chart axis labels, e.g. "5 Jan".
 */
export function formatShortDayMonth(ymd, locale = 'en') {
  const dt = parseYMD(ymd);
  if (!dt) return ymd || '';
  return dt.toLocaleDateString(locale === 'hi' ? 'hi-IN' : 'en-IN', {
    day: 'numeric',
    month: 'short',
  });
}

/**
 * Groups financial records into cycle weeks with date ranges and totals.
 */
export function groupItemsByWeek(
  items = [],
  { cycleStart, fallbackDates = [], getDate = (i) => i.date, getAmount = (i) => Number(i.amount || 0) } = {}
) {
  const allDates = [
    ...fallbackDates,
    ...items.map((item) => getDate(item)).filter(Boolean),
  ];

  const weekMap = new Map();

  for (const item of items) {
    const itemDate = getDate(item);
    const info = getWeekInfoForDate(itemDate, cycleStart, allDates);
    let bucket = weekMap.get(info.weekKey);
    if (!bucket) {
      bucket = {
        ...info,
        items: [],
        totalAmount: 0,
        count: 0,
      };
      weekMap.set(info.weekKey, bucket);
    }
    bucket.items.push(item);
    bucket.totalAmount += Number(getAmount(item) || 0);
    bucket.count += 1;
  }

  const chartWeeks = Array.from(weekMap.values()).sort((a, b) =>
    a.weekStartYMD.localeCompare(b.weekStartYMD)
  );
  const listWeeks = [...chartWeeks].reverse();

  return { chartWeeks, listWeeks };
}

