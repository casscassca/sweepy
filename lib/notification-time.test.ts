import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  EVENING_TIME,
  formatClock,
  inDayList,
  MORNING_TIME,
  normalizeTime,
  notificationTimeFields,
  notifyTimeFor,
} from "./notification-time";

describe("notification times", () => {
  it("uses the person's own time unless the chore sets one", () => {
    assert.equal(notifyTimeFor({}), null);
    assert.equal(notifyTimeFor({ notifyAt: "" }), null);
    assert.equal(notifyTimeFor({ notifyAt: MORNING_TIME }), "07:00");
    assert.equal(notifyTimeFor({ notifyAt: EVENING_TIME }), "17:00");
    assert.equal(notifyTimeFor({ notifyAt: "9:30" }), "09:30");
  });

  it("keeps timed chores out of the default list until a resend after their time", () => {
    assert.equal(inDayList(null, false, "08:00"), true);
    assert.equal(inDayList("07:00", false, "08:00"), false);
    assert.equal(inDayList("17:00", true, "08:00"), false);
    assert.equal(inDayList("07:00", true, "08:00"), true);
  });

  it("validates and formats times", () => {
    assert.equal(normalizeTime("25:00"), "");
    assert.equal(normalizeTime("12:60"), "");
    assert.equal(normalizeTime(null), "");
    assert.equal(normalizeTime("18:45:00"), "18:45");
    assert.equal(formatClock("07:00"), "7:00 AM");
    assert.equal(formatClock("17:00"), "5:00 PM");
    assert.equal(formatClock("00:05"), "12:05 AM");
  });

  it("only changes the fields a request sends", () => {
    assert.deepEqual(notificationTimeFields({}), {});
    assert.deepEqual(notificationTimeFields({ notifyAt: "17:00" }), { notifyAt: "17:00" });
    assert.deepEqual(notificationTimeFields({ notifyAt: "" }), { notifyAt: "" });
    const extra = { notifyAt: "07:00", twoStep: true };
    assert.deepEqual(notificationTimeFields(extra), { notifyAt: "07:00" });
  });
});
