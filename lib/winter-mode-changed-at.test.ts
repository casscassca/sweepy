import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { nextWinterChangedAt } from "./winter-mode-changed-at";

const stored = "2026-12-21T20:00:00.518Z";
const restart = "2026-12-26T20:35:15.589Z";
const now = "2026-12-26T21:00:00.000Z";

describe("winter mode changedAt", () => {
  it("keeps the stored time when an HA restart moves last_changed but winter mode stays on", () => {
    assert.equal(nextWinterChangedAt({ on: true, changedAt: stored }, true, restart, now), stored);
  });

  it("keeps the stored time when winter mode stays off and last_changed moves", () => {
    assert.equal(nextWinterChangedAt({ on: false, changedAt: stored }, false, restart, now), stored);
  });

  it("keeps the stored time when the same value is read without a last_changed", () => {
    assert.equal(nextWinterChangedAt({ on: true, changedAt: stored }, true, null, now), stored);
  });

  it("records HA's time on a real flip from on to off", () => {
    assert.equal(nextWinterChangedAt({ on: true, changedAt: stored }, false, restart, now), restart);
  });

  it("records HA's time on a real flip from off to on (POST confirm path)", () => {
    assert.equal(nextWinterChangedAt({ on: false, changedAt: stored }, true, restart, now), restart);
  });

  it("uses now for a real flip when HA gave no last_changed", () => {
    assert.equal(nextWinterChangedAt({ on: true, changedAt: stored }, false, null, now), now);
  });

  it("takes HA's time on the very first reading", () => {
    assert.equal(nextWinterChangedAt({ on: null, changedAt: null }, true, stored, now), stored);
  });

  it("uses now on the very first reading without a last_changed", () => {
    assert.equal(nextWinterChangedAt({ on: null, changedAt: null }, false, null, now), now);
  });

  it("fills in HA's time when the value is unchanged but no time was stored yet", () => {
    assert.equal(nextWinterChangedAt({ on: true, changedAt: null }, true, restart, now), restart);
  });
});
