-- AlterTable
ALTER TABLE "Task" ADD COLUMN "winterRule" TEXT NOT NULL DEFAULT 'any';

-- AlterTable
ALTER TABLE "Settings" ADD COLUMN "winterModeOn" BOOLEAN,
ADD COLUMN "winterModeChangedAt" TIMESTAMP(3),
ADD COLUMN "winterModeSeenAt" TIMESTAMP(3);
