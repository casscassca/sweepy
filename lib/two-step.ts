/**
 * Notification times and two-step chores (cover / uncover). Pure logic only;
 * the database side lives in two-step-db.ts.
 *
 * A two-step chore flips between an "off" state (Uncovered) and an "on" state
 * (Covered). Step 1 is offered on each day the season settings allow while the
 * state is off. Step 2 exists only while the state is on, whatever the season.
 */
import { addDays, format, parseISO } from "date-fns";

export const MORNING_TIME = "07:00";
export const EVENING_TIME = "17:00";
export const STEP_HORIZON = 21;
/** Completion layers written by two-step chores. Only "step1" is worth points. */
export const STEP_LAYERS = ["step1", "step1x", "step2"];
export const FREE_STEP_LAYERS = ["step1x", "step2"];

export function normalizeTime(value: unknown): string {
  if (typeof value !== "string") return "";
  const match = value.trim().match(/^(\d{1,2}):(\d{2})(?::\d{2})?$/);
  if (!match) return "";
  const hours = Number(match[1]);
  if (hours > 23 || Number(match[2]) > 59) return "";
  return `${String(hours).padStart(2, "0")}:${match[2]}`;
}

export function formatClock(time: string): string {
  const clean = normalizeTime(time);
  if (!clean) return "";
  const [h, m] = clean.split(":").map(Number);
  return `${h % 12 || 12}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
}

export type TwoStepNaming = {
  name: string;
  offStateName?: string | null;
  onStateName?: string | null;
  step1Name?: string | null;
  step2Name?: string | null;
};

/** "Cover trees" gives Cover trees / Uncover trees; "Trees" gives Cover Trees / Uncover Trees. */
export function defaultStepNames(name: string): { step1: string; step2: string } {
  const thing = name.trim().replace(/^(un)?cover(ing)?\b\s*/i, "");
  return {
    step1: thing ? `Cover ${thing}` : "Cover",
    step2: thing ? `Uncover ${thing}` : "Uncover",
  };
}

export function stepName(task: TwoStepNaming, step: number): string {
  if (step === 1) return task.step1Name?.trim() || defaultStepNames(task.name).step1;
  if (step === 2) return task.step2Name?.trim() || defaultStepNames(task.name).step2;
  return task.name;
}

export function stateName(task: TwoStepNaming, on: boolean): string {
  return on ? task.onStateName?.trim() || "Covered" : task.offStateName?.trim() || "Uncovered";
}

/** "Covered since 6:12 PM", with the date once it is no longer today. */
export function stateLine(
  task: TwoStepNaming & { stateOn?: boolean; stateChangedAt?: Date | string | null },
  now: Date = new Date(),
): string {
  const label = stateName(task, Boolean(task.stateOn));
  if (!task.stateChangedAt) return label;
  const at = new Date(task.stateChangedAt);
  if (Number.isNaN(at.getTime())) return label;
  const sameDay = format(at, "yyyy-MM-dd") === format(now, "yyyy-MM-dd");
  return `${label} since ${format(at, sameDay ? "h:mm a" : "MMM d, h:mm a")}`;
}

/** When a row's notification goes out. Null means it follows the person's own notify time. */
export function notifyTimeFor(
  task: { notifyAt?: string | null; step1At?: string | null; step2At?: string | null },
  step: number,
): string | null {
  if (step === 1) return normalizeTime(task.step1At) || EVENING_TIME;
  if (step === 2) return normalizeTime(task.step2At) || MORNING_TIME;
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

/** Skipped nights cost nothing, and step 2 is part of the step 1 charge. */
export function countsForLoad(row: { step?: number | null; skippedAt?: Date | string | null }) {
  return !row.skippedAt && row.step !== 2;
}

function shiftDay(day: string, days: number) {
  return format(addDays(parseISO(`${day}T12:00:00`), days), "yyyy-MM-dd");
}

/** Step 2 is the next morning, or the same day when its time is later than step 1's. */
export function step2Date(step1Day: string, today: string, step1At: string, step2At: string) {
  const due = step2At > step1At ? step1Day : shiftDay(step1Day, 1);
  return due < today ? today : due;
}

export type StepRow = {
  id: string;
  date: string;
  step: number;
  held?: boolean;
  completedAt?: Date | string | null;
  skippedAt?: Date | string | null;
};

/** What has to change so a two-step chore's open rows match its state and season. */
export function planTwoStep(opts: {
  stateOn: boolean;
  step2At: string;
  rows: StepRow[];
  today: string;
  /** Current time as HH:MM. */
  now: string;
  /** Season and winter settings. */
  active: (day: string) => boolean;
  allowed: (day: string) => boolean;
  horizon?: number;
}) {
  const { stateOn, rows, today, now, active, allowed } = opts;
  const create: Array<{ date: string; step: 1 | 2 }> = [];
  const remove: string[] = [];
  const move: Array<{ id: string; date: string }> = [];
  const yesterday = shiftDay(today, -1);

  for (const row of rows) {
    if (row.step !== 1 || row.completedAt) continue;
    if (row.skippedAt) {
      if (row.date < today) remove.push(row.id);
      continue;
    }
    if (row.date < today) {
      // Last night's row stays tappable until the morning time, then it lapses.
      if (!(row.date === yesterday && now < opts.step2At && !stateOn)) remove.push(row.id);
      continue;
    }
    const wanted = active(row.date) && (allowed(row.date) || Boolean(row.held));
    if (!wanted || (row.date === today && stateOn)) remove.push(row.id);
  }

  const horizon = opts.horizon ?? STEP_HORIZON;
  for (let i = 0; i < horizon; i++) {
    const date = shiftDay(today, i);
    if (date === today && stateOn) continue;
    if (!active(date) || !allowed(date)) continue;
    if (rows.some((r) => r.step === 1 && r.date === date)) continue;
    create.push({ date, step: 1 });
  }

  const openStep2 = rows.filter((r) => r.step === 2 && !r.completedAt).sort((a, b) => a.date.localeCompare(b.date));
  if (!stateOn) {
    remove.push(...openStep2.map((r) => r.id));
  } else {
    const [first, ...extra] = openStep2;
    remove.push(...extra.map((r) => r.id));
    const taken = (day: string) => rows.some((r) => r.step === 2 && r.date === day && r.id !== first?.id);
    if (!first) create.push({ date: taken(today) ? shiftDay(today, 1) : today, step: 2 });
    else if (first.date < today && !taken(today)) move.push({ id: first.id, date: today });
  }

  return { create, remove, move };
}

export type TaskStepInput = {
  notifyAt?: unknown;
  twoStep?: unknown;
  offStateName?: unknown;
  onStateName?: unknown;
  step1Name?: unknown;
  step2Name?: unknown;
  step1At?: unknown;
  step2At?: unknown;
};

/** Validated task columns for whichever of these fields the request sent. */
export function stepTaskFields(body: TaskStepInput) {
  const text = (value: unknown) => (typeof value === "string" ? value.trim().slice(0, 60) : "");
  return {
    ...(body.notifyAt !== undefined && { notifyAt: normalizeTime(body.notifyAt) }),
    ...(body.twoStep !== undefined && { twoStep: body.twoStep === true }),
    ...(body.offStateName !== undefined && { offStateName: text(body.offStateName) }),
    ...(body.onStateName !== undefined && { onStateName: text(body.onStateName) }),
    ...(body.step1Name !== undefined && { step1Name: text(body.step1Name) }),
    ...(body.step2Name !== undefined && { step2Name: text(body.step2Name) }),
    ...(body.step1At !== undefined && { step1At: normalizeTime(body.step1At) || EVENING_TIME }),
    ...(body.step2At !== undefined && { step2At: normalizeTime(body.step2At) || MORNING_TIME }),
    // Add-ons are a dirtiness idea and don't apply to two-step chores.
    ...(body.twoStep === true && {
      addonName: "", addonFrequencyDays: 0, addonLastDoneAt: null,
      addon2Name: "", addon2FrequencyDays: 0, addon2LastDoneAt: null,
    }),
  };
}
