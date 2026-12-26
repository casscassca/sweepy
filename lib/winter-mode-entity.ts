export const DEFAULT_WINTER_MODE_ENTITY = "input_boolean.elawn_winter_pause";

/** Home Assistant toggle that Sweepy treats as winter mode. */
export function winterModeEntity(): string {
  const raw = (process.env.WINTER_MODE_ENTITY ?? "").trim().replace(/^['"]+|["']+$/g, "");
  return raw || DEFAULT_WINTER_MODE_ENTITY;
}
