-- Run after migrations as the database and table owner:
-- psql -X -v app_role=your_app_role -f scripts/postgres-grants.sql
-- Connect to the target database first. app_role should be an existing,
-- dedicated login with no ownership or membership in privileged roles.
\set ON_ERROR_STOP on
BEGIN;

GRANT USAGE ON SCHEMA public TO :"app_role";
GRANT USAGE ON TYPE public.profile_role, public.appointment_status, public.audit_outcome TO :"app_role";

GRANT SELECT, INSERT, UPDATE, DELETE
  ON public."user", public.account, public.session, public.verification
  TO :"app_role";
GRANT SELECT, INSERT, UPDATE
  ON public.profiles, public.assignments, public.appointments, public.records
  TO :"app_role";
GRANT SELECT, INSERT ON public.patient_invitations, public.staff_invitations TO :"app_role";
GRANT UPDATE (consumed_at) ON public.patient_invitations, public.staff_invitations TO :"app_role";
GRANT SELECT, INSERT ON public.record_history, public.audit_events TO :"app_role";

COMMIT;
