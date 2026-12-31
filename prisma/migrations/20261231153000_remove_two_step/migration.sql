-- Remove two-step chore state. Keep the per-chore notification time.
-- Skipped nights belonged only to two-step chores.
DELETE FROM "DailyAssignment" WHERE "step" > 0 AND "skippedAt" IS NOT NULL AND "completedAt" IS NULL;

-- Two-step chores could have more than one assignment on the same day.
-- Keep one assignment per day before restoring the original unique index.
DELETE FROM "DailyAssignment" a
USING (
  SELECT "id",
         ROW_NUMBER() OVER (
           PARTITION BY "date", "taskId"
           ORDER BY ("completedAt" IS NOT NULL) DESC, "completedAt" DESC NULLS LAST, "step" ASC, "id" ASC
         ) AS n
  FROM "DailyAssignment"
) d
WHERE a."id" = d."id" AND d.n > 1;

DROP INDEX "DailyAssignment_date_taskId_step_key";

ALTER TABLE "DailyAssignment"
DROP COLUMN "step",
DROP COLUMN "skippedAt";

CREATE UNIQUE INDEX "DailyAssignment_date_taskId_key" ON "DailyAssignment"("date", "taskId");

ALTER TABLE "Task"
DROP COLUMN "twoStep",
DROP COLUMN "offStateName",
DROP COLUMN "onStateName",
DROP COLUMN "step1Name",
DROP COLUMN "step2Name",
DROP COLUMN "step1At",
DROP COLUMN "step2At",
DROP COLUMN "stateOn",
DROP COLUMN "stateChangedAt",
DROP COLUMN "stateChangedBy";
