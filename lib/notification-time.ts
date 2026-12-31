/** Optional per-chore notification times. */
export const MORNING_TIME = "07:00";
export const EVENING_TIME = "17:00";

export function normalizeTime(value: unknown): string {
  if (typeof value !== "string") return "";
  const match = value.trim().match(/^(\d{1,2}):(\d{2})(?::\d{2})?$/);
  if (!match) return "";
  const hours = Number(match[1]);
  if (hours > 23 || Number(match[2]) > 59) return "";
  return String(hours).padStart(2, "0") + ":" + match[2];
}

export function formatClock(time: string): string {
  const clean = normalizeTime(time);
  if (!clean) return "";
  const [h, m] = clean.split(":").map(Number);
  return (h % 12 || 12) + ":" + String(m).padStart(2, "0") + " " + (h < 12 ? "AM" : "PM");
}

/** When a chore's notification goes out. Null means it follows the person's own notify time. */
export function notifyTimeFor(task: { notifyAt?: string | null }): string | null {
  return normalizeTime(task.notifyAt) || null;
}

/**
 * Whether a whole-list send includes a row. Chores with their own time stay out
 * of the morning list; a resend or nudge repeats them once their time has passed.
 */
export function inDayList(time: string | null, resend: boolean, now: string) {
  if (!time) return true;
  return resend && time <= now;
}

/** Validated notification column, when the request sent one. */
export function notificationTimeFields(body: { notifyAt?: unknown }) {
  return body.notifyAt !== undefined ? { notifyAt: normalizeTime(body.notifyAt) } : {};
}
