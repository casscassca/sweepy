import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { dirtinessRatio } from "./dirtiness";
import { isCatchUpTask, isDueToday, isTaskEligible } from "./addon";
import {
  activeMonthMask,
  encodeActiveMonths,
  formatActiveMonths,
  isInSeason,
  isSeasonalCatchUp,
  isSeasonalDueToday,
  nextAllowedInSeason,
  nextSeasonStartDay,
  normalizeActiveMonths,
  parseActiveMonths,
  seasonStartDay,
  seasonalLastDone,
  withSeasonalDirt,
} from "./seasons";

const noon = (day: string) => new Date(day + "T12:00:00-06:00");

describe("active months parsing", () => {
  it("treats empty, null, and all 12 months as all year", () => {
    assert.equal(parseActiveMonths(null), null);
    assert.equal(parseActiveMonths(""), null);
    assert.equal(encodeActiveMonths([]), null);
    assert.equal(encodeActiveMonths([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]), null);
    assert.equal(isInSeason(null, "2026-07-04"), true);
    assert.deepEqual(activeMonthMask(null), Array(12).fill(true));
  });

  it("stores a wrapping set sorted and drops junk", () => {
    assert.equal(encodeActiveMonths([12, 1, 2, 11, 2]), "1,2,11,12");
    assert.deepEqual(parseActiveMonths("1,2,11,12"), [1, 2, 11, 12]);
    assert.equal(normalizeActiveMonths(["Nov", "dec", "January", 2]), "1,2,11,12");
    assert.equal(normalizeActiveMonths("11, 12, 1, 2"), "1,2,11,12");
    assert.equal(normalizeActiveMonths([0, 13, "x"]), null);
    assert.equal(normalizeActiveMonths(undefined), null);
  });

  it("checks the month of a household day", () => {
    assert.equal(isInSeason("1,2,11,12", "2026-11-01"), true);
    assert.equal(isInSeason("1,2,11,12", "2027-02-28"), true);
    assert.equal(isInSeason("1,2,11,12", "2027-03-01"), false);
    assert.equal(isInSeason("1,2,11,12", "2026-10-31"), false);
    // Late evening Chicago on Oct 31 is already Nov 1 in UTC; the household day wins.
    assert.equal(isInSeason("11", new Date("2026-11-01T03:00:00Z")), false);
    assert.equal(isInSeason("11", new Date("2026-11-01T15:00:00Z")), true);
  });
});

describe("season start", () => {
  it("finds the start of a wrapping Nov–Feb season", () => {
    assert.equal(seasonStartDay("11,12,1,2", "2026-11-15"), "2026-11-01");
    assert.equal(seasonStartDay("11,12,1,2", "2026-12-31"), "2026-11-01");
    assert.equal(seasonStartDay("11,12,1,2", "2027-01-01"), "2026-11-01");
    assert.equal(seasonStartDay("11,12,1,2", "2027-02-10"), "2026-11-01");
    assert.equal(seasonStartDay("11,12,1,2", "2027-03-01"), null);
  });

  it("finds the start of a plain season and separate runs", () => {
    assert.equal(seasonStartDay("6,7,8", "2026-08-20"), "2026-06-01");
    assert.equal(seasonStartDay("3,4,9", "2026-04-02"), "2026-03-01");
    assert.equal(seasonStartDay("3,4,9", "2026-09-02"), "2026-09-01");
    assert.equal(seasonStartDay(null, "2026-09-02"), null);
  });

  it("finds the next season start after a day", () => {
    assert.equal(nextSeasonStartDay("11,12,1,2", "2026-06-10"), "2026-11-01");
    assert.equal(nextSeasonStartDay("11,12,1,2", "2026-12-10"), "2027-11-01");
    assert.equal(nextSeasonStartDay("11,12,1,2", "2027-03-05"), "2027-11-01");
    assert.equal(nextSeasonStartDay("3,4,9", "2026-05-10"), "2026-09-01");
    assert.equal(nextSeasonStartDay("3,4,9", "2026-10-10"), "2027-03-01");
  });

  it("lands on the next allowed weekday that is in season", () => {
    // 2026-11-01 is a Sunday. Mondays only = "1".
    assert.equal(nextAllowedInSeason("1", "11,12,1,2", "2026-10-20"), "2026-11-02");
    assert.equal(nextAllowedInSeason(null, "11,12,1,2", "2026-10-20"), "2026-11-01");
    assert.equal(nextAllowedInSeason(null, "11,12,1,2", "2026-10-20", "2026-10-31"), null);
    assert.equal(nextAllowedInSeason(null, null, "2026-10-20"), "2026-10-20");
  });
});

describe("seasonal dirtiness", () => {
  const winter = "11,12,1,2";

  it("leaves all-year chores unchanged", () => {
    const task = { lastDoneAt: noon("2026-01-01"), frequencyDays: 7, activeMonths: null };
    assert.equal(seasonalLastDone(task, "2026-12-01"), task.lastDoneAt);
    assert.equal(withSeasonalDirt(task, "2026-12-01"), task);
  });

  it("brings a chore due at the season start instead of massively overdue", () => {
    // Weekly chore last done in March, season starts Nov 1.
    const task = { lastDoneAt: noon("2026-03-10"), frequencyDays: 7, activeMonths: winter };
    assert.ok(dirtinessRatio(task.lastDoneAt, 7, noon("2026-11-01")) > 2);
    assert.equal(dirtinessRatio(seasonalLastDone(task, "2026-11-01"), 7, noon("2026-11-01")), 1);
    assert.equal(isSeasonalDueToday(task, noon("2026-11-01"), "2026-11-01"), true);
    assert.equal(isSeasonalCatchUp(task, noon("2026-11-01"), "2026-11-01"), false);
    // A week later, still not done: now past due, counted from the season start.
    assert.equal(isSeasonalCatchUp(task, noon("2026-11-09"), "2026-11-09"), true);
  });

  it("treats a never-done seasonal chore as due at the season start", () => {
    const task = { lastDoneAt: null, frequencyDays: 14, activeMonths: "6,7,8" };
    assert.equal(isCatchUpTask(task, noon("2026-06-01")), true);
    assert.equal(isSeasonalDueToday(task, noon("2026-06-01"), "2026-06-01"), true);
    assert.equal(isSeasonalCatchUp(task, noon("2026-06-01"), "2026-06-01"), false);
  });

  it("carries the season start across the new year for wrapping seasons", () => {
    const task = { lastDoneAt: noon("2026-02-20"), frequencyDays: 30, activeMonths: winter };
    // January is still the season that began Nov 1, so it is overdue from Nov 1, not from Feb.
    const ratio = dirtinessRatio(seasonalLastDone(task, "2027-01-15"), 30, noon("2027-01-15"));
    // 75 days after Nov 1, every 30 days: capped at the dirtiness maximum (3).
    assert.equal(ratio, 3);
    const slow = { ...task, frequencyDays: 60 };
    assert.equal(dirtinessRatio(seasonalLastDone(slow, "2027-01-15"), 60, noon("2027-01-15")), 135 / 60);
    // Next winter, it comes due again on Nov 1.
    assert.equal(dirtinessRatio(seasonalLastDone(task, "2027-11-01"), 30, noon("2027-11-01")), 1);
  });

  it("keeps the normal schedule when the chore only comes due after the season starts", () => {
    // Done Oct 28, every 14 days → due Nov 11, after the Nov 1 start.
    const task = { lastDoneAt: noon("2026-10-28"), frequencyDays: 14, activeMonths: winter };
    assert.equal(seasonalLastDone(task, "2026-11-03"), task.lastDoneAt);
    assert.equal(isSeasonalDueToday(task, noon("2026-11-03"), "2026-11-03"), false);
    assert.equal(isSeasonalCatchUp(task, noon("2026-11-12"), "2026-11-12"), true);
    assert.equal(isSeasonalCatchUp(task, noon("2026-11-13"), "2026-11-13"), true);
    assert.equal(isSeasonalDueToday(task, noon("2026-11-11"), "2026-11-11"), true);
  });

  it("uses completions made during the season as normal", () => {
    const task = { lastDoneAt: noon("2026-11-05"), frequencyDays: 7, activeMonths: winter };
    assert.equal(seasonalLastDone(task, "2026-11-08"), task.lastDoneAt);
    assert.equal(dirtinessRatio(seasonalLastDone(task, "2026-11-12"), 7, noon("2026-11-12")), 1);
  });

  it("never reads as due or overdue while out of season", () => {
    const task = { lastDoneAt: noon("2025-01-01"), frequencyDays: 7, activeMonths: winter, dueOnly: false };
    for (const day of ["2026-03-01", "2026-06-15", "2026-10-31"]) {
      assert.equal(isSeasonalCatchUp(task, noon(day), day), false, day);
      assert.equal(isSeasonalDueToday(task, noon(day), day), false, day);
      assert.ok(dirtinessRatio(seasonalLastDone(task, day), 7, noon(day)) < 1, day);
    }
    const never = { lastDoneAt: null, frequencyDays: 7, activeMonths: winter };
    assert.equal(isSeasonalCatchUp(never, noon("2026-06-15"), "2026-06-15"), false);
  });

  it("does not change due checks for all-year chores", () => {
    const task = { lastDoneAt: noon("2026-01-01"), frequencyDays: 7 };
    assert.equal(isSeasonalCatchUp(task, noon("2026-06-15"), "2026-06-15"), isCatchUpTask(task, noon("2026-06-15")));
    assert.equal(isSeasonalDueToday(task, noon("2026-06-15"), "2026-06-15"), isDueToday(task, noon("2026-06-15")));
  });
});

describe("month labels", () => {
  it("describes runs, including wrapping ones", () => {
    assert.equal(formatActiveMonths(null), "");
    assert.equal(formatActiveMonths("11,12,1,2"), "Nov–Feb");
    assert.equal(formatActiveMonths("6,7,8"), "Jun–Aug");
    assert.equal(formatActiveMonths("3,4,9"), "Mar, Apr, Sep");
    assert.equal(formatActiveMonths("5"), "May");
    assert.equal(formatActiveMonths("12,1"), "Dec, Jan");
  });
});
