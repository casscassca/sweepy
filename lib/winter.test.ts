import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { dirtinessRatio } from "./dirtiness";
import { isChoreActive, isSeasonalCatchUp, isSeasonalDueToday, nextAllowedInSeason, seasonalLastDone } from "./seasons";
import { normalizeWinterRule, winterActiveSinceDay, winterAllows, winterRuleLabel } from "./winter";

const noon = (day: string) => new Date(day + "T12:00:00-06:00");
const winterOnSince = (day: string) => ({ on: true, changedAt: noon(day).toISOString() });
const winterOffSince = (day: string) => ({ on: false, changedAt: noon(day).toISOString() });

describe("winter rule", () => {
  it("defaults to any time and accepts the API spellings", () => {
    assert.equal(normalizeWinterRule(undefined), "any");
    assert.equal(normalizeWinterRule("nonsense"), "any");
    assert.equal(normalizeWinterRule("only"), "only");
    assert.equal(normalizeWinterRule("Winter only"), "only");
    assert.equal(normalizeWinterRule("skip"), "skip");
    assert.equal(normalizeWinterRule("not-winter"), "skip");
    assert.deepEqual(["any", "only", "skip"].map(winterRuleLabel), ["Any time", "Winter only", "Not in winter"]);
  });

  it("decides whether winter mode allows a chore", () => {
    assert.equal(winterAllows("any", winterOnSince("2026-12-01")), true);
    assert.equal(winterAllows("only", winterOnSince("2026-12-01")), true);
    assert.equal(winterAllows("only", winterOffSince("2026-03-01")), false);
    assert.equal(winterAllows("skip", winterOnSince("2026-12-01")), false);
    assert.equal(winterAllows("skip", winterOffSince("2026-03-01")), true);
    // Unknown winter mode hides nothing.
    assert.equal(winterAllows("only", { on: null, changedAt: null }), true);
    assert.equal(winterAllows("skip", null), true);
  });

  it("combines with active months", () => {
    const hedges = { activeMonths: "4,5,6,7,8,9,10", winterRule: "skip" };
    assert.equal(isChoreActive(hedges, "2026-06-10", winterOffSince("2026-03-01")), true);
    assert.equal(isChoreActive(hedges, "2026-06-10", winterOnSince("2026-06-01")), false);
    assert.equal(isChoreActive(hedges, "2026-12-10", winterOffSince("2026-12-01")), false);
    const plants = { activeMonths: null, winterRule: "only" };
    assert.equal(isChoreActive(plants, "2026-12-10", winterOnSince("2026-12-01")), true);
    assert.equal(isChoreActive(plants, "2026-12-10", winterOffSince("2026-03-01")), false);
  });

  it("knows when the current winter stretch began", () => {
    assert.equal(winterActiveSinceDay("only", winterOnSince("2026-12-01")), "2026-12-01");
    assert.equal(winterActiveSinceDay("only", winterOffSince("2026-03-01")), null);
    assert.equal(winterActiveSinceDay("skip", winterOffSince("2026-03-01")), "2026-03-01");
    assert.equal(winterActiveSinceDay("skip", winterOnSince("2026-12-01")), null);
    assert.equal(winterActiveSinceDay("any", winterOnSince("2026-12-01")), null);
  });
});

describe("winter mode dirtiness", () => {
  it("brings a Not-in-winter chore due fresh when winter mode turns off", () => {
    const mow = { lastDoneAt: noon("2026-10-20"), frequencyDays: 7, winterRule: "skip" };
    const spring = winterOffSince("2027-03-15");
    assert.equal(isSeasonalDueToday(mow, noon("2027-03-15"), "2027-03-15", spring), true);
    assert.equal(isSeasonalCatchUp(mow, noon("2027-03-15"), "2027-03-15", spring), false);
    assert.equal(isSeasonalCatchUp(mow, noon("2027-03-23"), "2027-03-23", spring), true);
  });

  it("brings a Winter-only chore due fresh when winter mode turns on", () => {
    const cover = { lastDoneAt: noon("2026-01-10"), frequencyDays: 30, winterRule: "only" };
    const winter = winterOnSince("2026-12-05");
    assert.equal(dirtinessRatio(seasonalLastDone(cover, "2026-12-05", winter), 30, noon("2026-12-05")), 1);
    assert.equal(isSeasonalCatchUp(cover, noon("2026-12-05"), "2026-12-05", winter), false);
  });

  it("never reads as due or overdue while winter mode rules it out", () => {
    const mow = { lastDoneAt: noon("2026-05-01"), frequencyDays: 7, winterRule: "skip" };
    const winter = winterOnSince("2026-12-01");
    assert.equal(isSeasonalCatchUp(mow, noon("2027-02-01"), "2027-02-01", winter), false);
    assert.equal(isSeasonalDueToday(mow, noon("2027-02-01"), "2027-02-01", winter), false);
    assert.equal(dirtinessRatio(seasonalLastDone(mow, "2027-02-01", winter), 7, noon("2027-02-01")), 0);
    const cover = { lastDoneAt: null, frequencyDays: 7, winterRule: "only" };
    assert.equal(isSeasonalCatchUp(cover, noon("2026-07-01"), "2026-07-01", winterOffSince("2026-03-01")), false);
  });

  it("keeps the normal schedule when done after winter mode flipped", () => {
    const mow = { lastDoneAt: noon("2027-03-20"), frequencyDays: 7, winterRule: "skip" };
    const spring = winterOffSince("2027-03-15");
    assert.equal(seasonalLastDone(mow, "2027-03-22", spring), mow.lastDoneAt);
  });

  it("uses the later of the season start and the winter mode flip", () => {
    const task = { lastDoneAt: noon("2026-06-01"), frequencyDays: 7, activeMonths: "11,12,1,2", winterRule: "skip" };
    // Season began Nov 1, but winter mode only turned off Dec 10.
    const late = winterOffSince("2026-12-10");
    assert.equal(dirtinessRatio(seasonalLastDone(task, "2026-12-10", late), 7, noon("2026-12-10")), 1);
    // Winter mode turned off before the season: season start wins.
    const early = winterOffSince("2026-10-01");
    assert.equal(dirtinessRatio(seasonalLastDone(task, "2026-11-01", early), 7, noon("2026-11-01")), 1);
  });

  it("does not schedule a chore onto any day while winter mode rules it out", () => {
    assert.equal(nextAllowedInSeason(null, null, "2026-12-10", undefined, { winterRule: "skip", winter: winterOnSince("2026-12-01") }), null);
    assert.equal(nextAllowedInSeason(null, null, "2026-12-10", undefined, { winterRule: "skip", winter: winterOffSince("2026-03-01") }), "2026-12-10");
    assert.equal(nextAllowedInSeason(null, "11,12,1,2", "2026-10-10", undefined, { winterRule: "only", winter: winterOnSince("2026-09-01") }), "2026-11-01");
  });

  it("leaves any-time chores unchanged", () => {
    const task = { lastDoneAt: noon("2026-01-01"), frequencyDays: 7, winterRule: "any" };
    assert.equal(seasonalLastDone(task, "2026-12-01", winterOnSince("2026-11-01")), task.lastDoneAt);
    assert.equal(isSeasonalCatchUp(task, noon("2026-12-01"), "2026-12-01", winterOnSince("2026-11-01")), true);
  });
});
