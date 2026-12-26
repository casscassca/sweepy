import { isAllowedOnDate } from "./allowed-days";
import { addCalendarDays, calendarDayStr } from "./dates";
import { isCatchUpTask, isDueToday } from "./addon";
import { winterActiveSinceDay, winterAllows, type WinterState } from "./winter";

/** Months are 1–12. Stored like allowedDays: "11,12,1,2". Null = every month. */
export const MONTH_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;
export const MONTH_FULL = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
] as const;

export const SEASON_PRESETS: { label: string; months: number[] }[] = [
  { label: "Spring", months: [3, 4, 5] },
  { label: "Summer", months: [6, 7, 8] },
  { label: "Fall", months: [9, 10, 11] },
  { label: "Winter", months: [12, 1, 2] },
];

const MONTH_NAMES: Record<string, number> = {};
MONTH_SHORT.forEach((name, i) => {
  MONTH_NAMES[name.toLowerCase()] = i + 1;
  MONTH_NAMES[MONTH_FULL[i].toLowerCase()] = i + 1;
});

function monthNumber(raw: unknown): number | null {
  if (typeof raw === "number") return Number.isInteger(raw) && raw >= 1 && raw <= 12 ? raw : null;
  if (typeof raw !== "string") return null;
  const text = raw.trim().toLowerCase();
  if (!text) return null;
  if (/^\d+$/.test(text)) {
    const n = Number(text);
    return n >= 1 && n <= 12 ? n : null;
  }
  return MONTH_NAMES[text] ?? null;
}

function cleanMonths(values: unknown[]): number[] | null {
  const months = [...new Set(values.map(monthNumber).filter((n): n is number => n !== null))]
    .sort((a, b) => a - b);
  if (months.length === 0 || months.length === 12) return null;
  return months;
}

/** Active months, or null when the chore runs all year. */
export function parseActiveMonths(raw: string | null | undefined): number[] | null {
  if (!raw?.trim()) return null;
  return cleanMonths(raw.split(","));
}

export function encodeActiveMonths(months: unknown[]): string | null {
  return cleanMonths(months)?.join(",") ?? null;
}

/** API input: array of month numbers or names, or a comma string. Empty / all 12 = all year. */
export function normalizeActiveMonths(raw: unknown): string | null {
  if (raw == null || raw === "") return null;
  if (Array.isArray(raw)) return encodeActiveMonths(raw);
  if (typeof raw === "string") return encodeActiveMonths(raw.split(","));
  if (typeof raw === "number") return encodeActiveMonths([raw]);
  return null;
}

export function activeMonthMask(raw: string | null | undefined): boolean[] {
  const months = parseActiveMonths(raw);
  return Array.from({ length: 12 }, (_, i) => (months ? months.includes(i + 1) : true));
}

function dayOf(date: Date | string): string {
  return typeof date === "string" && /^\d{4}-\d{2}-\d{2}/.test(date) ? date.slice(0, 10) : calendarDayStr(date);
}

function monthOf(day: string): number {
  return Number(day.slice(5, 7));
}

export function isSeasonal(activeMonths: string | null | undefined): boolean {
  return parseActiveMonths(activeMonths) !== null;
}

/** True when the chore may show up on this household day. */
export function isInSeason(activeMonths: string | null | undefined, date: Date | string): boolean {
  const months = parseActiveMonths(activeMonths);
  if (!months) return true;
  return months.includes(monthOf(dayOf(date)));
}

function shiftMonth(year: number, month: number, delta: number): { year: number; month: number } {
  const index = year * 12 + (month - 1) + delta;
  return { year: Math.floor(index / 12), month: (index % 12) + 1 };
}

function firstOfMonth(year: number, month: number): string {
  return year + "-" + String(month).padStart(2, "0") + "-01";
}

/**
 * First day of the run of active months that contains this day (handles runs
 * that wrap the new year, e.g. Nov–Feb). Null when all year or out of season.
 */
export function seasonStartDay(activeMonths: string | null | undefined, date: Date | string): string | null {
  const months = parseActiveMonths(activeMonths);
  if (!months) return null;
  const day = dayOf(date);
  let year = Number(day.slice(0, 4));
  let month = monthOf(day);
  if (!months.includes(month)) return null;
  for (let i = 0; i < 11; i++) {
    const prev = shiftMonth(year, month, -1);
    if (!months.includes(prev.month)) break;
    year = prev.year;
    month = prev.month;
  }
  return firstOfMonth(year, month);
}

/** First day of the next run of active months that starts after this day. Null when all year. */
export function nextSeasonStartDay(activeMonths: string | null | undefined, date: Date | string): string | null {
  const months = parseActiveMonths(activeMonths);
  if (!months) return null;
  const day = dayOf(date);
  let { year, month } = { year: Number(day.slice(0, 4)), month: monthOf(day) };
  for (let i = 0; i < 13; i++) {
    const next = shiftMonth(year, month, 1);
    year = next.year;
    month = next.month;
    const before = shiftMonth(year, month, -1);
    if (months.includes(month) && !months.includes(before.month)) return firstOfMonth(year, month);
  }
  return null;
}

/** Noon UTC is the same calendar day in Chicago, so day math stays stable. */
function dayInstant(day: string): Date {
  return new Date(day + "T12:00:00Z");
}

export type SeasonalTask = {
  lastDoneAt?: Date | string | null;
  frequencyDays?: number;
  activeMonths?: string | null;
  winterRule?: string | null;
};

/** Months allow this day and winter mode allows this chore. */
export function isChoreActive(
  task: { activeMonths?: string | null; winterRule?: string | null },
  date: Date | string,
  winter?: WinterState | null,
): boolean {
  return isInSeason(task.activeMonths, date) && winterAllows(task.winterRule, winter);
}

/**
 * The "last done" to use for dirtiness on a given day.
 *
 * All-year chores: unchanged.
 * In season: if the chore was last done before this season started and its
 * interval ran out before the season started, treat it as coming due on the
 * first day of the season instead of carrying the off-season gap as overdue.
 * A chore done recently enough that it only comes due after the season starts
 * keeps its normal schedule. Never-done seasonal chores also come due at the
 * season start.
 * Out of season: pretend it comes due on the next season start, so it never
 * reads as due or overdue while resting.
 */
export function seasonalLastDone(
  task: SeasonalTask,
  date: Date | string,
  winter?: WinterState | null,
): Date | string | null {
  const lastDoneAt = task.lastDoneAt ?? null;
  const months = parseActiveMonths(task.activeMonths);
  const winterSince = winterActiveSinceDay(task.winterRule, winter);
  if (!months && !winterSince && winterAllows(task.winterRule, winter)) return lastDoneAt;
  const day = dayOf(date);
  const freq = Math.max(1, Math.round(task.frequencyDays ?? 0) || 1);
  if (!winterAllows(task.winterRule, winter) && isInSeason(task.activeMonths, day)) {
    // Resting because of winter mode: reads as just cleaned until winter mode flips.
    return dayInstant(day);
  }
  const start = seasonStartDay(task.activeMonths, day);
  if (months && !start) {
    const next = nextSeasonStartDay(task.activeMonths, day);
    return next ? dayInstant(addCalendarDays(next, -freq)) : lastDoneAt;
  }
  // Active: the current stretch began at the later of the season start and the
  // day winter mode last flipped into a state this chore runs in.
  let activeFrom = start;
  if (winterSince && winterSince <= day && (!activeFrom || winterSince > activeFrom)) activeFrom = winterSince;
  if (!activeFrom) return lastDoneAt;
  const dueAtStart = dayInstant(addCalendarDays(activeFrom, -freq));
  if (!lastDoneAt) return dueAtStart;
  const lastDay = calendarDayStr(lastDoneAt);
  if (lastDay >= activeFrom) return lastDoneAt;
  const naturalDue = addCalendarDays(lastDay, freq);
  if (naturalDue >= activeFrom) return lastDoneAt;
  return dueAtStart;
}

/** Copy of the task with lastDoneAt swapped for the seasonal one. */
export function withSeasonalDirt<T extends SeasonalTask>(task: T, date: Date | string, winter?: WinterState | null): T {
  if (!isSeasonal(task.activeMonths) && !winterActiveSinceDay(task.winterRule, winter) && winterAllows(task.winterRule, winter)) return task;
  return { ...task, lastDoneAt: seasonalLastDone(task, date, winter) };
}

export function formatActiveMonths(raw: string | null | undefined): string {
  const months = parseActiveMonths(raw);
  if (!months) return "";
  // Start each run at a month whose predecessor is off, so Nov–Feb reads
  // "Nov–Feb" rather than "Jan–Feb, Nov–Dec".
  const set = new Set(months);
  const runs: string[] = [];
  for (const start of months) {
    if (set.has(start === 1 ? 12 : start - 1)) continue;
    let end = start;
    let len = 1;
    while (len < 12 && set.has(end === 12 ? 1 : end + 1)) {
      end = end === 12 ? 1 : end + 1;
      len++;
    }
    if (len === 1) runs.push(MONTH_SHORT[start - 1]);
    else if (len === 2) runs.push(MONTH_SHORT[start - 1] + ", " + MONTH_SHORT[end - 1]);
    else runs.push(MONTH_SHORT[start - 1] + "–" + MONTH_SHORT[end - 1]);
  }
  return runs.join(", ");
}

/**
 * First day on or after "from" (and on or before "until", if given) that is both
 * an allowed weekday and in season. Null when there is none in range.
 */
export function nextAllowedInSeason(
  allowedDays: string | null | undefined,
  activeMonths: string | null | undefined,
  from: string,
  until?: string,
  winterGate?: { winterRule?: string | null; winter?: WinterState | null },
): string | null {
  if (winterGate && !winterAllows(winterGate.winterRule, winterGate.winter)) return null;
  let day = from.slice(0, 10);
  const end = (until ?? addCalendarDays(day, 400)).slice(0, 10);
  while (day <= end) {
    if (isAllowedOnDate(allowedDays, day) && isInSeason(activeMonths, day)) return day;
    day = addCalendarDays(day, 1);
  }
  return null;
}

type DueTask = SeasonalTask & Parameters<typeof isCatchUpTask>[0];

/** Past due, ignoring chores that are resting out of season. */
export function isSeasonalCatchUp(task: DueTask, asOf: Date = new Date(), day: Date | string = calendarDayStr(), winter?: WinterState | null) {
  if (!isChoreActive(task, day, winter)) return false;
  return isCatchUpTask(withSeasonalDirt(task, day, winter), asOf);
}

/** Due today, ignoring chores that are resting out of season. */
export function isSeasonalDueToday(task: DueTask, asOf: Date = new Date(), day: Date | string = calendarDayStr(), winter?: WinterState | null) {
  if (!isChoreActive(task, day, winter)) return false;
  return isDueToday(withSeasonalDirt(task, day, winter), asOf);
}
