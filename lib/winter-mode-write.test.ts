import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { parseWinterModeRequest, writeWinterModeToHa } from "./winter-mode-write";

type Call = { url: string; method: string; auth: string | null; body: string | null };

const realFetch = globalThis.fetch;
let calls: Call[] = [];

function mockFetch(handler: (call: Call) => Response | Promise<Response>) {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    const call: Call = {
      url: String(input),
      method: init?.method ?? "GET",
      auth: headers.get("authorization"),
      body: typeof init?.body === "string" ? init.body : null,
    };
    calls.push(call);
    return handler(call);
  }) as typeof fetch;
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

beforeEach(() => {
  calls = [];
  process.env.HA_URL = "http://ha.test:8123/";
  process.env.HA_TOKEN = "test-token";
  delete process.env.WINTER_MODE_ENTITY;
});

afterEach(() => {
  globalThis.fetch = realFetch;
});

describe("winter mode request body", () => {
  it("accepts only a boolean on", () => {
    assert.deepEqual(parseWinterModeRequest({ on: true }), { ok: true, on: true });
    assert.deepEqual(parseWinterModeRequest({ on: false }), { ok: true, on: false });
    for (const bad of [null, undefined, "on", [], {}, { on: "true" }, { on: 1 }, { on: null }]) {
      assert.equal(parseWinterModeRequest(bad).ok, false, JSON.stringify(bad));
    }
  });
});

describe("writing winter mode to Home Assistant", () => {
  it("turns the default toggle on with the HA token and reads it back", async () => {
    mockFetch((call) => {
      if (call.method === "POST") return json([]);
      return json({ state: "on", last_changed: "2026-12-26T20:00:00+00:00" });
    });
    const result = await writeWinterModeToHa(true);
    assert.deepEqual(result, { ok: true, on: true, changedAt: "2026-12-26T20:00:00.000Z" });
    assert.equal(calls.length, 2);
    assert.equal(calls[0].url, "http://ha.test:8123/api/services/input_boolean/turn_on");
    assert.equal(calls[0].auth, "Bearer test-token");
    assert.deepEqual(JSON.parse(calls[0].body ?? ""), { entity_id: "input_boolean.elawn_winter_pause" });
    assert.equal(calls[1].method, "GET");
    assert.equal(calls[1].url, "http://ha.test:8123/api/states/input_boolean.elawn_winter_pause");
    assert.equal(calls[1].auth, "Bearer test-token");
  });

  it("turns off the entity named by WINTER_MODE_ENTITY", async () => {
    process.env.WINTER_MODE_ENTITY = "'input_boolean.winter_mode'";
    mockFetch((call) => (call.method === "POST" ? json([]) : json({ state: "off" })));
    const result = await writeWinterModeToHa(false);
    assert.deepEqual(result, { ok: true, on: false, changedAt: null });
    assert.equal(calls[0].url, "http://ha.test:8123/api/services/input_boolean/turn_off");
    assert.deepEqual(JSON.parse(calls[0].body ?? ""), { entity_id: "input_boolean.winter_mode" });
  });

  it("fails when Home Assistant rejects the service call", async () => {
    mockFetch(() => new Response("nope", { status: 401 }));
    const result = await writeWinterModeToHa(false);
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.status, 502);
      assert.match(result.error, /rejected the change \(401\)/);
    }
    assert.equal(calls.length, 1);
  });

  it("fails when Home Assistant cannot be reached", async () => {
    mockFetch(() => {
      throw new TypeError("fetch failed");
    });
    const result = await writeWinterModeToHa(true);
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.status, 502);
      assert.match(result.error, /Could not reach Home Assistant/);
    }
  });

  it("fails when Home Assistant is not configured, without calling it", async () => {
    delete process.env.HA_TOKEN;
    mockFetch(() => json([]));
    const result = await writeWinterModeToHa(true);
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.status, 503);
    assert.equal(calls.length, 0);
  });

  it("fails when the read-back shows the toggle did not change", async () => {
    mockFetch((call) => (call.method === "POST" ? json([]) : json({ state: "on" })));
    const result = await writeWinterModeToHa(false);
    assert.equal(result.ok, false);
    if (!result.ok) assert.match(result.error, /still on/);
  });

  it("trusts the requested value when the read-back itself fails", async () => {
    mockFetch((call) => (call.method === "POST" ? json([]) : new Response("", { status: 500 })));
    assert.deepEqual(await writeWinterModeToHa(false), { ok: true, on: false, changedAt: null });
  });

  it("refuses to call a service on something that is not an input_boolean", async () => {
    process.env.WINTER_MODE_ENTITY = "switch.something";
    mockFetch(() => json([]));
    const result = await writeWinterModeToHa(true);
    assert.equal(result.ok, false);
    assert.equal(calls.length, 0);
  });
});
