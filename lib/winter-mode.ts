import { haConfig } from "./ha";
import { prisma } from "./prisma";
import { WINTER_UNKNOWN, type WinterState } from "./winter";
import { winterModeEntity } from "./winter-mode-entity";
import { writeWinterModeToHa } from "./winter-mode-write";
import { nextWinterChangedAt } from "./winter-mode-changed-at";

export { DEFAULT_WINTER_MODE_ENTITY, winterModeEntity } from "./winter-mode-entity";


export type WinterModeStatus = {
  on: boolean | null;
  entity: string;
  /** "home-assistant" when the live toggle was read recently, "last-known" when falling back, "unknown" when never read. */
  source: "home-assistant" | "last-known" | "unknown";
  changedAt: string | null;
  updatedAt: string | null;
  error: string | null;
};

type Runtime = {
  started: boolean;
  live: boolean;
  on: boolean | null;
  changedAt: string | null;
  seenAt: string | null;
  error: string | null;
  loadedCache: boolean;
  cacheLoad: Promise<void> | null;
  socket: WebSocket | null;
};

const KEY = Symbol.for("sweepy.winterMode");

function rt(): Runtime {
  const g = globalThis as typeof globalThis & { [KEY]?: Runtime };
  if (!g[KEY]) {
    g[KEY] = {
      started: false,
      live: false,
      on: null,
      changedAt: null,
      seenAt: null,
      error: null,
      loadedCache: false,
      cacheLoad: null,
      socket: null,
    };
  }
  return g[KEY];
}

function parseOn(state: unknown): boolean | null {
  if (state === "on") return true;
  if (state === "off") return false;
  return null;
}

/** Load the stored state once; concurrent callers wait for the same load to finish. */
function loadCache(): Promise<void> {
  const r = rt();
  if (!r.cacheLoad) r.cacheLoad = doLoadCache();
  return r.cacheLoad;
}

async function doLoadCache() {
  const r = rt();
  r.loadedCache = true;
  try {
    const s = await prisma.settings.findUnique({
      where: { id: "singleton" },
      select: { winterModeOn: true, winterModeChangedAt: true, winterModeSeenAt: true },
    });
    if (s && s.winterModeOn !== null && r.on === null) {
      r.on = s.winterModeOn;
      r.changedAt = s.winterModeChangedAt?.toISOString() ?? null;
      r.seenAt = s.winterModeSeenAt?.toISOString() ?? null;
    }
  } catch (err) {
    console.error("[winter] could not load last known state", err);
  }
}

async function record(on: boolean, changedAt: string | null) {
  // Compare against the stored state, not an empty runtime: the websocket can
  // report before the stored state has loaded, and a restart must not look new.
  await loadCache();
  const r = rt();
  const flipped = r.on !== null && r.on !== on;
  const nextChangedAt = nextWinterChangedAt({ on: r.on, changedAt: r.changedAt }, on, changedAt);
  const changed = r.on !== on || nextChangedAt !== r.changedAt;
  r.on = on;
  r.changedAt = nextChangedAt;
  r.seenAt = new Date().toISOString();
  r.live = true;
  r.error = null;
  try {
    await prisma.settings.upsert({
      where: { id: "singleton" },
      create: {
        id: "singleton",
        winterModeOn: r.on,
        winterModeChangedAt: r.changedAt ? new Date(r.changedAt) : null,
        winterModeSeenAt: new Date(r.seenAt),
      },
      update: {
        winterModeOn: r.on,
        winterModeChangedAt: r.changedAt ? new Date(r.changedAt) : null,
        winterModeSeenAt: new Date(r.seenAt),
      },
    });
  } catch (err) {
    console.error("[winter] could not save last known state", err);
  }
  if (changed || flipped) {
    console.log("[winter] winter mode is " + (on ? "on" : "off"));
    try {
      const { prepareAssignments } = await import("./scheduler");
      await prepareAssignments();
      const { scheduleHaMqttSync } = await import("./ha-mqtt");
      scheduleHaMqttSync();
    } catch (err) {
      console.error("[winter] refresh after change failed", err);
    }
  }
}

/** Read the toggle over Home Assistant's REST API with the same HA_URL / HA_TOKEN the listener uses. */
export async function refreshWinterMode(): Promise<boolean> {
  const ha = haConfig();
  const r = rt();
  if (!ha) {
    r.live = false;
    r.error = "HA_URL or HA_TOKEN is not set";
    return false;
  }
  try {
    const res = await fetch(ha.url + "/api/states/" + encodeURIComponent(winterModeEntity()), {
      headers: { Authorization: "Bearer " + ha.token },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) {
      r.live = false;
      r.error = "HA " + res.status + " reading " + winterModeEntity();
      return false;
    }
    const body = (await res.json()) as { state?: unknown; last_changed?: unknown };
    const on = parseOn(body.state);
    if (on === null) {
      r.live = false;
      r.error = winterModeEntity() + " is " + String(body.state);
      return false;
    }
    await record(on, typeof body.last_changed === "string" ? new Date(body.last_changed).toISOString() : null);
    return true;
  } catch (err) {
    r.live = false;
    r.error = err instanceof Error ? err.message : String(err);
    return false;
  }
}

function connectSocket() {
  const ha = haConfig();
  const r = rt();
  if (!ha) return;
  const url = ha.url.replace(/^http/, "ws") + "/api/websocket";
  let socket: WebSocket;
  try {
    socket = new WebSocket(url);
  } catch (err) {
    r.error = err instanceof Error ? err.message : String(err);
    setTimeout(connectSocket, 30_000);
    return;
  }
  r.socket = socket;
  let subId = 0;
  let nextId = 1;
  socket.addEventListener("message", (ev) => {
    let msg: { type?: string; id?: number; event?: { data?: { entity_id?: string; new_state?: { state?: unknown; last_changed?: unknown } | null } } };
    try {
      msg = JSON.parse(String(ev.data ?? ""));
    } catch {
      return;
    }
    if (msg.type === "auth_required") {
      socket.send(JSON.stringify({ type: "auth", access_token: ha.token }));
    } else if (msg.type === "auth_ok") {
      subId = nextId++;
      socket.send(JSON.stringify({ id: subId, type: "subscribe_events", event_type: "state_changed" }));
      void refreshWinterMode();
    } else if (msg.type === "event" && msg.event?.data?.entity_id === winterModeEntity()) {
      const next = msg.event.data.new_state;
      const on = parseOn(next?.state);
      if (on === null) {
        void refreshWinterMode();
        return;
      }
      void record(on, typeof next?.last_changed === "string" ? new Date(next.last_changed).toISOString() : null);
    }
  });
  const retry = () => {
    if (r.socket !== socket) return;
    r.socket = null;
    r.live = false;
    setTimeout(connectSocket, 30_000);
  };
  socket.addEventListener("close", retry);
  socket.addEventListener("error", () => {
    try { socket.close(); } catch { /* already closed */ }
  });
}

/** Start following the winter mode toggle. Safe to call more than once. */
export function startWinterModeSync() {
  const r = rt();
  if (r.started) return;
  r.started = true;
  void loadCache().then(() => refreshWinterMode());
  connectSocket();
  // Backstop if a websocket event is missed or the socket is down.
  setInterval(() => { void refreshWinterMode(); }, 5 * 60_000);
}

/** Current winter mode for scheduling and display, falling back to the last known state. */
export async function getWinterState(): Promise<WinterState> {
  startWinterModeSync();
  await loadCache();
  const r = rt();
  if (r.on === null) return WINTER_UNKNOWN;
  return { on: r.on, changedAt: r.changedAt };
}

export async function winterModeStatus(): Promise<WinterModeStatus> {
  startWinterModeSync();
  await loadCache();
  if (rt().on === null || !rt().live) await refreshWinterMode();
  const r = rt();
  return {
    on: r.on,
    entity: winterModeEntity(),
    source: r.on === null ? "unknown" : r.live ? "home-assistant" : "last-known",
    changedAt: r.changedAt,
    updatedAt: r.seenAt,
    error: r.live ? null : r.error,
  };
}

export type SetWinterModeResult =
  | { ok: true; status: WinterModeStatus }
  | { ok: false; httpStatus: number; error: string; status: WinterModeStatus };

/**
 * Change winter mode in Home Assistant, then store it in Sweepy.
 * If Home Assistant rejects the change or cannot be reached, the stored state is left alone.
 */
export async function setWinterMode(on: boolean): Promise<SetWinterModeResult> {
  startWinterModeSync();
  await loadCache();
  const result = await writeWinterModeToHa(on);
  if (!result.ok) {
    return { ok: false, httpStatus: result.status, error: result.error, status: await winterModeStatus() };
  }
  await record(result.on, result.changedAt);
  return { ok: true, status: await winterModeStatus() };
}
