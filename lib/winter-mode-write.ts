import { haConfig, postHaService } from "./ha";
import { winterModeEntity } from "./winter-mode-entity";

export type WinterModeWriteResult =
  | { ok: true; on: boolean; changedAt: string | null }
  | { ok: false; status: number; error: string };

/** Parse the POST /api/winter-mode body. Only a real boolean is accepted. */
export function parseWinterModeRequest(body: unknown): { ok: true; on: boolean } | { ok: false; error: string } {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { ok: false, error: "Send { \"on\": true } or { \"on\": false }" };
  }
  const on = (body as { on?: unknown }).on;
  if (typeof on !== "boolean") return { ok: false, error: "\"on\" must be true or false" };
  return { ok: true, on };
}

/**
 * Flip the Home Assistant winter mode toggle (input_boolean.turn_on / turn_off on
 * the configured entity) and read it back. Nothing local is changed here; the
 * caller stores the result only when this succeeds.
 */
export async function writeWinterModeToHa(on: boolean): Promise<WinterModeWriteResult> {
  const ha = haConfig();
  const entity = winterModeEntity();
  if (!ha) return { ok: false, status: 503, error: "Home Assistant is not configured (HA_URL or HA_TOKEN is not set)" };
  if (!entity.startsWith("input_boolean.")) {
    return { ok: false, status: 500, error: entity + " is not an input_boolean, so Sweepy will not change it" };
  }

  let res: { ok: boolean; status: number; body: string };
  try {
    res = await postHaService(ha, "input_boolean", on ? "turn_on" : "turn_off", { entity_id: entity });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, status: 502, error: "Could not reach Home Assistant: " + msg };
  }
  if (!res.ok) {
    return { ok: false, status: 502, error: "Home Assistant rejected the change (" + res.status + ")" + (res.body ? ": " + res.body.slice(0, 200) : "") };
  }

  // Read back so Sweepy stores what Home Assistant actually has.
  try {
    const state = await fetch(ha.url + "/api/states/" + encodeURIComponent(entity), {
      headers: { Authorization: "Bearer " + ha.token },
      signal: AbortSignal.timeout(10_000),
    });
    if (state.ok) {
      const body = (await state.json()) as { state?: unknown; last_changed?: unknown };
      if (body.state === "on" || body.state === "off") {
        const actual = body.state === "on";
        const changedAt = typeof body.last_changed === "string" ? new Date(body.last_changed).toISOString() : null;
        if (actual !== on) {
          return { ok: false, status: 502, error: "Home Assistant accepted the change but " + entity + " is still " + body.state };
        }
        return { ok: true, on: actual, changedAt };
      }
      return { ok: false, status: 502, error: entity + " is " + String(body.state) + " in Home Assistant" };
    }
  } catch {
    // The service call succeeded; fall through and trust the requested value.
  }
  return { ok: true, on, changedAt: null };
}
