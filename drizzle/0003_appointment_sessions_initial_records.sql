ALTER TABLE "appointments" ALTER COLUMN "session_number" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "audit_events" ALTER COLUMN "actor_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "record_history" ALTER COLUMN "actor_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "audit_events" ADD COLUMN "source_assignment_id" uuid;--> statement-breakpoint
ALTER TABLE "profiles" ADD COLUMN "last_appointment_session_number" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "record_history" ADD COLUMN "source_assignment_id" uuid;--> statement-breakpoint
ALTER TABLE "audit_events" ADD CONSTRAINT "audit_events_source_assignment_id_assignments_id_fk" FOREIGN KEY ("source_assignment_id") REFERENCES "public"."assignments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "record_history" ADD CONSTRAINT "record_history_source_assignment_id_assignments_id_fk" FOREIGN KEY ("source_assignment_id") REFERENCES "public"."assignments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "appointments" ADD CONSTRAINT "appointments_confirmed_has_session_number" CHECK ("appointments"."status" <> 'confirmed' or "appointments"."session_number" is not null);--> statement-breakpoint
ALTER TABLE "audit_events" ADD CONSTRAINT "audit_events_actor_or_backfill" CHECK ("audit_events"."actor_id" is not null or
    ("audit_events"."action" = 'record.initial_backfill' and "audit_events"."resource_type" = 'record'
    and "audit_events"."resource_id" is not null and "audit_events"."outcome" = 'allowed'
    and "audit_events"."source_assignment_id" is not null));--> statement-breakpoint
ALTER TABLE "profiles" ADD CONSTRAINT "profiles_last_appointment_session_nonnegative" CHECK ("profiles"."last_appointment_session_number" >= 0);--> statement-breakpoint
ALTER TABLE "record_history" ADD CONSTRAINT "record_history_actor_or_backfill" CHECK ("record_history"."actor_id" is not null or
    ("record_history"."version" = 1 and "record_history"."source_assignment_id" is not null));--> statement-breakpoint

-- Preserve all numbers previously stored, even on cancelled and requested appointments.
UPDATE "profiles" AS patient
SET "last_appointment_session_number" = greatest(patient."last_appointment_session_number", issued.maximum)
FROM (
  SELECT "patient_id", max("session_number") AS maximum
  FROM "appointments"
  WHERE "session_number" IS NOT NULL
  GROUP BY "patient_id"
) AS issued
WHERE patient."id" = issued."patient_id";--> statement-breakpoint

-- Run during a stopped-API deployment. These locks also keep the candidate set
-- stable against direct writes while regularizing existing assignments.
LOCK TABLE "assignments", "records" IN SHARE ROW EXCLUSIVE MODE;--> statement-breakpoint

WITH candidates AS (
  SELECT DISTINCT ON (assignment."patient_id")
    assignment."patient_id", assignment."id" AS assignment_id
  FROM "assignments" AS assignment
  JOIN "profiles" AS patient ON patient."id" = assignment."patient_id" AND patient."role" = 'patient'
  JOIN "profiles" AS clinician ON clinician."id" = assignment."clinician_id" AND clinician."role" = 'clinician'
  WHERE assignment."revoked_at" IS NULL
    AND NOT EXISTS (SELECT 1 FROM "records" WHERE "records"."patient_id" = assignment."patient_id")
  ORDER BY assignment."patient_id", assignment."assigned_at", assignment."id"
),
opened AS (
  INSERT INTO "records" ("patient_id")
  SELECT "patient_id" FROM candidates
  RETURNING *
),
snapshots AS (
  INSERT INTO "record_history" ("record_id", "version", "snapshot", "source_assignment_id")
  SELECT opened."id", opened."version", jsonb_build_object(
    'id', opened."id",
    'patientId', opened."patient_id",
    'sessionCount', opened."session_count",
    'consultationReason', opened."consultation_reason",
    'triggers', opened."triggers",
    'orientationPlan', opened."orientation_plan",
    'followUp', opened."follow_up",
    'version', opened."version",
    'archivedAt', opened."archived_at",
    'createdAt', to_char(opened."created_at" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'updatedAt', to_char(opened."updated_at" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
  ), candidates.assignment_id
  FROM opened JOIN candidates USING ("patient_id")
  RETURNING "record_id", "source_assignment_id"
)
-- The migration performed the opening. The original assigning admin is
-- traceable through source_assignment_id, without attributing this action to them.
INSERT INTO "audit_events" ("action", "resource_type", "resource_id", "outcome", "source_assignment_id")
SELECT 'record.initial_backfill', 'record', "record_id"::text, 'allowed', "source_assignment_id"
FROM snapshots;
