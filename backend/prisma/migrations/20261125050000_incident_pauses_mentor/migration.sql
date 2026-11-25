-- AlterTable
ALTER TABLE "SafetyIncident" ADD COLUMN     "pausesMentor" BOOLEAN NOT NULL DEFAULT false;


-- Existing reports were all created with an automatic pause.
UPDATE "SafetyIncident" SET "pausesMentor" = true;
