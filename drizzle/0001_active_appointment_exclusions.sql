CREATE EXTENSION IF NOT EXISTS btree_gist WITH SCHEMA public;
--> statement-breakpoint
ALTER TABLE "appointments"
  ADD CONSTRAINT "appointments_patient_active_no_overlap"
  EXCLUDE USING gist (
    "patient_id" public.gist_text_ops WITH =,
    tstzrange("starts_at", "ends_at", '[)') WITH &&
  )
  WHERE ("status" IN ('requested', 'confirmed'));
--> statement-breakpoint
ALTER TABLE "appointments"
  ADD CONSTRAINT "appointments_clinician_active_no_overlap"
  EXCLUDE USING gist (
    "clinician_id" public.gist_text_ops WITH =,
    tstzrange("starts_at", "ends_at", '[)') WITH &&
  )
  WHERE ("status" IN ('requested', 'confirmed'));
