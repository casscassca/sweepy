import { calendarDayStr } from "./dates";

/**
 * Winter mode follows a Home Assistant toggle (default input_boolean.elawn_winter_pause).
 * Each chore says how it relates to winter mode.
 */
export type WinterRule = "any" | "only" | "skip";

export const WINTER_RULES: { value: WinterRule; label: string; hint: string }[] = [
  { value: "any", label: "Any time", hint: "Shows whether or not winter mode is on" },
  { value: "only", label: "Winter only", hint: "For example, cover the outdoor plants" },
  { value: "skip", label: "Not in winter", hint: "For example, trim hedges or mow the front yard" },
];

export function normalizeWinterRule(raw: unknown): WinterRule {
  if (typeof raw !== "string") return "any";
  const text = raw.trim().toLowerCase().replace(/[\s-]+/g, "_");
  if (text === "only" || text === "only_winter" || text === "only_in_winter_mode" || text === "winter_only") return "only";
  if (text === "skip" || text === "skip_winter" || text === "skip_in_winter_mode" || text === "not_winter") return "skip";
  return "any";
}

export type WinterState = {
  /** null = never learned from Home Assistant. */
  on: boolean | null;
  /** When the toggle last changed, ISO. */
  changedAt: string | null;
};

export const WINTER_UNKNOWN: WinterState = { on: null, changedAt: null };

export function winterAllows(rule: string | null | undefined, winter: WinterState | null | undefined): boolean {
  const r = normalizeWinterRule(rule);
  if (r === "any") return true;
  // Unknown winter mode: don't hide anything.
  if (!winter || winter.on === null) return true;
  return r === "only" ? winter.on : !winter.on;
}

/** Household day the current winter-mode stretch began, for chores that depend on it. */
export function winterActiveSinceDay(rule: string | null | undefined, winter: WinterState | null | undefined): string | null {
  const r = normalizeWinterRule(rule);
  if (r === "any" || !winter || winter.on === null || !winter.changedAt) return null;
  if (!winterAllows(r, winter)) return null;
  return calendarDayStr(winter.changedAt);
}

export function winterRuleLabel(rule: string | null | undefined): string {
  const r = normalizeWinterRule(rule);
  return WINTER_RULES.find((x) => x.value === r)?.label ?? "Any time";
}
