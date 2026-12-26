import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  countsForLoad,
  defaultStepNames,
  inDayList,
  normalizeTime,
  notifyTimeFor,
  planTwoStep,
  stateLine,
  step2Date,
  stepName,
  stepTaskFields,
  type StepRow,
} from "./two-step";
import { parseNotifyAction } from "./notify-action";
import { cleanerCompletionName } from "./cleaner";

const today = "2026-12-26";
const plan = (opts: Partial<Parameters<typeof planTwoStep>[0]> = {}) =>
  planTwoStep({
    stateOn: false, step2At: "07:00", rows: [], today, now: "12:00",
    active: () => true, allowed: () => true, horizon: 3, ...opts,
  });
const row = (id: string, date: string, step: number, extra: Partial<StepRow> = {}): StepRow => ({ id, date, step, ...extra });

describe("two-step scheduling", () => {
  it("offers step 1 on each in-season day while uncovered", () => {
    assert.deepEqual(plan().create.map((c) => [c.date, c.step]), [[today, 1], ["2026-12-27", 1], ["2026-12-28", 1]]);
  });

  it("offers nothing new while the season or winter setting is off", () => {
    const result = plan({ active: () => false, rows: [row("a", today, 1)] });
    assert.deepEqual(result.create, []);
    assert.deepEqual(result.remove, ["a"]);
  });

  it("does not offer step 1 today while already covered, and keeps one step 2", () => {
    const result = plan({ stateOn: true, rows: [row("a", today, 1), row("u", "2026-12-25", 2)] });
    assert.deepEqual(result.remove, ["a"]);
    assert.deepEqual(result.move, [{ id: "u", date: today }]);
    assert.ok(result.create.every((c) => c.step === 1 && c.date > today));
  });

  it("still offers the uncover after winter mode turns off", () => {
    const result = plan({ stateOn: true, active: () => false });
    assert.deepEqual(result.create, [{ date: today, step: 2 }]);
  });

  it("drops the uncover when nothing is covered", () => {
    assert.deepEqual(plan({ rows: [row("u", today, 2)] }).remove, ["u"]);
  });

  it("does not offer a skipped or finished night again", () => {
    for (const extra of [{ skippedAt: new Date() }, { completedAt: new Date() }]) {
      const result = plan({ rows: [row("a", today, 1, extra)] });
      assert.ok(!result.create.some((c) => c.date === today));
      assert.deepEqual(result.remove, []);
    }
  });

  it("lets an ignored night lapse at the morning time", () => {
    const rows = [row("old", "2026-12-25", 1)];
    assert.deepEqual(plan({ rows, now: "00:30" }).remove, []);
    assert.deepEqual(plan({ rows, now: "07:00" }).remove, ["old"]);
  });

  it("puts step 2 the next morning, or later the same day if its time is later", () => {
    assert.equal(step2Date(today, today, "17:00", "07:00"), "2026-12-27");
    assert.equal(step2Date("2026-12-25", today, "17:00", "07:00"), today);
    assert.equal(step2Date(today, today, "07:00", "19:00"), today);
  });
});

describe("two-step points and notifications", () => {
  it("charges the cover only: uncover and skipped rows cost nothing", () => {
    assert.equal(countsForLoad({ step: 1 }), true);
    assert.equal(countsForLoad({ step: 0 }), true);
    assert.equal(countsForLoad({ step: 2 }), false);
    assert.equal(countsForLoad({ step: 1, skippedAt: new Date() }), false);
  });

  it("uses each step's time, and the person's own time for ordinary chores", () => {
    assert.equal(notifyTimeFor({}, 0), null);
    assert.equal(notifyTimeFor({ notifyAt: "" }, 0), null);
    assert.equal(notifyTimeFor({ notifyAt: "9:30" }, 0), "09:30");
    assert.equal(notifyTimeFor({}, 1), "17:00");
    assert.equal(notifyTimeFor({}, 2), "07:00");
  });

  it("keeps timed chores out of the morning list until a resend after their time", () => {
    assert.equal(inDayList(null, false, "08:00"), true);
    assert.equal(inDayList("07:00", false, "08:00"), false);
    assert.equal(inDayList("17:00", true, "08:00"), false);
    assert.equal(inDayList("07:00", true, "08:00"), true);
  });

  it("reads Skip from the notification", () => {
    assert.deepEqual(parseNotifyAction("SKIP_abc"), { kind: "skip", assignmentId: "abc" });
  });
});

describe("two-step naming and fields", () => {
  it("derives action names from the chore name", () => {
    assert.deepEqual(defaultStepNames("Cover the trees"), { step1: "Cover the trees", step2: "Uncover the trees" });
    assert.deepEqual(defaultStepNames("Trees"), { step1: "Cover Trees", step2: "Uncover Trees" });
    assert.equal(stepName({ name: "Hose", step1Name: "Bring hose in" }, 1), "Bring hose in");
    assert.equal(cleanerCompletionName({ name: "Cover the trees" }, "step2"), "Uncover the trees");
  });

  it("shows the state and since when", () => {
    const now = new Date("2026-12-26T20:00:00");
    const task = { name: "Trees", stateOn: true, stateChangedAt: new Date("2026-12-26T18:12:00") };
    assert.equal(stateLine(task, now), "Covered since 6:12 PM");
    assert.equal(stateLine({ name: "Trees" }, now), "Uncovered");
  });

  it("only touches the fields a request sends", () => {
    assert.deepEqual(stepTaskFields({}), {});
    assert.equal(normalizeTime("25:00"), "");
    assert.equal(stepTaskFields({ step1At: "bad" }).step1At, "17:00");
  });
});
