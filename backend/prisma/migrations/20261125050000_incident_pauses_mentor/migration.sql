-- AlterTable
ALTER TABLE "SafetyIncident" ADD COLUMN     "pausesMentor" BOOLEAN NOT NULL DEFAULT false;

-- SafetyIncident has FORCE ROW LEVEL SECURITY: without an RLS context this
-- UPDATE would silently match zero rows. Run it as SYSTEM for this
-- migration's transaction only.
SELECT set_config('app.role', 'SYSTEM', true);

-- Backfill from what actually happened when each report was filed:
--  * reports filed with the conditional auto-pause recorded autoPaused in the
--    SAFETY_INCIDENT_REPORTED audit entry, so use that;
--  * older reports (no autoPaused recorded) all paused the mentor, so true.
UPDATE "SafetyIncident" AS i
SET "pausesMentor" = COALESCE(
  (
    SELECT (a."metadata" ->> 'autoPaused')::boolean
    FROM "AuditLog" AS a
    WHERE a."action" = 'SAFETY_INCIDENT_REPORTED'
      AND a."resourceId" = i."id"
      AND a."metadata" ? 'autoPaused'
    ORDER BY a."createdAt" ASC
    LIMIT 1
  ),
  true
);
