-- AlterTable
ALTER TABLE "Task" ADD COLUMN "notifyAt" TEXT NOT NULL DEFAULT '',
ADD COLUMN "twoStep" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "offStateName" TEXT NOT NULL DEFAULT '',
ADD COLUMN "onStateName" TEXT NOT NULL DEFAULT '',
ADD COLUMN "step1Name" TEXT NOT NULL DEFAULT '',
ADD COLUMN "step2Name" TEXT NOT NULL DEFAULT '',
ADD COLUMN "step1At" TEXT NOT NULL DEFAULT '17:00',
ADD COLUMN "step2At" TEXT NOT NULL DEFAULT '07:00',
ADD COLUMN "stateOn" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "stateChangedAt" TIMESTAMP(3),
ADD COLUMN "stateChangedBy" TEXT NOT NULL DEFAULT '';

-- AlterTable
ALTER TABLE "DailyAssignment" ADD COLUMN "step" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN "skippedAt" TIMESTAMP(3);

-- DropIndex
DROP INDEX "DailyAssignment_date_taskId_key";

-- CreateIndex
CREATE UNIQUE INDEX "DailyAssignment_date_taskId_step_key" ON "DailyAssignment"("date", "taskId", "step");
