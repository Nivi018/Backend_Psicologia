import { relations, sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

const dateTime = (name: string) => timestamp(name, { withTimezone: true });

export const user = pgTable("user", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  emailVerified: boolean("email_verified").notNull().default(false),
  image: text("image"),
  createdAt: dateTime("created_at").notNull().defaultNow(),
  updatedAt: dateTime("updated_at").notNull().defaultNow().$onUpdate(() => new Date()),
});

export const session = pgTable("session", {
  id: text("id").primaryKey(),
  expiresAt: dateTime("expires_at").notNull(),
  token: text("token").notNull().unique(),
  createdAt: dateTime("created_at").notNull().defaultNow(),
  updatedAt: dateTime("updated_at").notNull().$onUpdate(() => new Date()),
  ipAddress: text("ip_address"),
  userAgent: text("user_agent"),
  userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
}, (table) => [
  index("session_user_id_idx").on(table.userId),
]);

export const account = pgTable("account", {
  id: text("id").primaryKey(),
  accountId: text("account_id").notNull(),
  providerId: text("provider_id").notNull(),
  userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
  accessToken: text("access_token"),
  refreshToken: text("refresh_token"),
  idToken: text("id_token"),
  accessTokenExpiresAt: dateTime("access_token_expires_at"),
  refreshTokenExpiresAt: dateTime("refresh_token_expires_at"),
  scope: text("scope"),
  password: text("password"),
  createdAt: dateTime("created_at").notNull().defaultNow(),
  updatedAt: dateTime("updated_at").notNull().$onUpdate(() => new Date()),
}, (table) => [
  index("account_user_id_idx").on(table.userId),
  uniqueIndex("account_provider_account_uidx").on(table.providerId, table.accountId),
]);

export const verification = pgTable("verification", {
  id: text("id").primaryKey(),
  identifier: text("identifier").notNull(),
  value: text("value").notNull(),
  expiresAt: dateTime("expires_at").notNull(),
  createdAt: dateTime("created_at").notNull().defaultNow(),
  updatedAt: dateTime("updated_at").notNull().defaultNow().$onUpdate(() => new Date()),
}, (table) => [
  index("verification_identifier_idx").on(table.identifier),
]);

export const userRelations = relations(user, ({ many }) => ({
  sessions: many(session),
  accounts: many(account),
}));

export const sessionRelations = relations(session, ({ one }) => ({
  user: one(user, { fields: [session.userId], references: [user.id] }),
}));

export const accountRelations = relations(account, ({ one }) => ({
  user: one(user, { fields: [account.userId], references: [user.id] }),
}));

export const profileRole = pgEnum("profile_role", ["patient", "clinician", "admin"]);
export const appointmentStatus = pgEnum("appointment_status", ["requested", "confirmed", "cancelled"]);
export const auditOutcome = pgEnum("audit_outcome", ["allowed", "denied"]);

export const profiles = pgTable("profiles", {
  id: text("id").primaryKey().references(() => user.id),
  role: profileRole("role").notNull(),
  controlNumber: text("control_number"),
  phone: text("phone"),
  givenName: text("given_name").notNull(),
  familyName: text("family_name").notNull(),
  sex: text("sex"),
  age: integer("age"),
  maritalStatus: text("marital_status"),
  address: text("address"),
  program: text("program"),
  modality: text("modality"),
  semester: integer("semester"),
  lastAppointmentSessionNumber: integer("last_appointment_session_number").notNull().default(0),
  createdAt: dateTime("created_at").notNull().defaultNow(),
}, (table) => [
  uniqueIndex("profiles_role_control_number_uidx").on(table.role, table.controlNumber),
  check("profiles_control_number_nonblank", sql`btrim(${table.controlNumber}) <> ''`),
  check("profiles_age_nonnegative", sql`${table.age} >= 0`),
  check("profiles_semester_nonnegative", sql`${table.semester} >= 0`),
  check("profiles_last_appointment_session_nonnegative", sql`${table.lastAppointmentSessionNumber} >= 0`),
]);

export const patientInvitations = pgTable("patient_invitations", {
  id: uuid("id").primaryKey().defaultRandom(),
  tokenHash: text("token_hash").notNull().unique(),
  email: text("email").notNull(),
  controlNumber: text("control_number").notNull(),
  createdBy: text("created_by").notNull().references(() => profiles.id),
  createdAt: dateTime("created_at").notNull().defaultNow(),
  expiresAt: dateTime("expires_at").notNull(),
  consumedAt: dateTime("consumed_at"),
}, (table) => [
  check("patient_invitations_email_nonblank", sql`btrim(${table.email}) <> ''`),
  check("patient_invitations_control_number_nonblank", sql`btrim(${table.controlNumber}) <> ''`),
  check("patient_invitations_token_hash_nonblank", sql`btrim(${table.tokenHash}) <> ''`),
  check("patient_invitations_expiration_time", sql`${table.expiresAt} > ${table.createdAt}`),
  check("patient_invitations_consumption_time",
    sql`${table.consumedAt} >= ${table.createdAt} and ${table.consumedAt} < ${table.expiresAt}`),
]);

export const staffInvitations = pgTable("staff_invitations", {
  id: uuid("id").primaryKey().defaultRandom(),
  tokenHash: text("token_hash").notNull().unique(),
  email: text("email").notNull(),
  createdBy: text("created_by").notNull().references(() => profiles.id),
  createdAt: dateTime("created_at").notNull().defaultNow(),
  expiresAt: dateTime("expires_at").notNull(),
  consumedAt: dateTime("consumed_at"),
}, (table) => [
  check("staff_invitations_email_nonblank", sql`btrim(${table.email}) <> ''`),
  check("staff_invitations_token_hash_nonblank", sql`btrim(${table.tokenHash}) <> ''`),
  check("staff_invitations_expiration_time", sql`${table.expiresAt} > ${table.createdAt}`),
  check("staff_invitations_consumption_time",
    sql`${table.consumedAt} >= ${table.createdAt} and ${table.consumedAt} < ${table.expiresAt}`),
]);

export const assignments = pgTable("assignments", {
  id: uuid("id").primaryKey().defaultRandom(),
  patientId: text("patient_id").notNull().references(() => profiles.id),
  clinicianId: text("clinician_id").notNull().references(() => profiles.id),
  assignedBy: text("assigned_by").notNull().references(() => profiles.id),
  assignedAt: dateTime("assigned_at").notNull().defaultNow(),
  revokedAt: dateTime("revoked_at"),
  revokedBy: text("revoked_by").references(() => profiles.id),
}, (table) => [
  uniqueIndex("assignments_active_pair_uidx").on(table.patientId, table.clinicianId)
    .where(sql`${table.revokedAt} is null`),
  index("assignments_active_clinician_idx").on(table.clinicianId, table.patientId)
    .where(sql`${table.revokedAt} is null`),
  check("assignments_distinct_participants", sql`${table.patientId} <> ${table.clinicianId}`),
  check("assignments_revocation_pair", sql`(${table.revokedAt} is null) = (${table.revokedBy} is null)`),
  check("assignments_revocation_time", sql`${table.revokedAt} >= ${table.assignedAt}`),
]);

// The two active-appointment exclusion constraints live in a custom SQL migration.
export const appointments = pgTable("appointments", {
  id: uuid("id").primaryKey().defaultRandom(),
  patientId: text("patient_id").notNull().references(() => profiles.id),
  clinicianId: text("clinician_id").notNull().references(() => profiles.id),
  title: text("title").notNull(),
  sessionNumber: integer("session_number"),
  startsAt: dateTime("starts_at").notNull(),
  endsAt: dateTime("ends_at").notNull(),
  status: appointmentStatus("status").notNull().default("requested"),
  createdAt: dateTime("created_at").notNull().defaultNow(),
  updatedAt: dateTime("updated_at").notNull().defaultNow(),
}, (table) => [
  index("appointments_patient_starts_at_idx").on(table.patientId, table.startsAt),
  index("appointments_clinician_starts_at_idx").on(table.clinicianId, table.startsAt),
  check("appointments_distinct_participants", sql`${table.patientId} <> ${table.clinicianId}`),
  check("appointments_title_nonblank", sql`btrim(${table.title}) <> ''`),
  check("appointments_session_number_positive", sql`${table.sessionNumber} > 0`),
  check("appointments_confirmed_has_session_number",
    sql`${table.status} <> 'confirmed' or ${table.sessionNumber} is not null`),
  check("appointments_end_after_start", sql`${table.endsAt} > ${table.startsAt}`),
]);

export const records = pgTable("records", {
  id: uuid("id").primaryKey().defaultRandom(),
  patientId: text("patient_id").notNull().references(() => profiles.id),
  sessionCount: integer("session_count").notNull().default(0),
  consultationReason: text("consultation_reason"),
  triggers: text("triggers"),
  orientationPlan: text("orientation_plan"),
  followUp: text("follow_up"),
  version: integer("version").notNull().default(1),
  archivedAt: dateTime("archived_at"),
  createdAt: dateTime("created_at").notNull().defaultNow(),
  updatedAt: dateTime("updated_at").notNull().defaultNow(),
}, (table) => [
  index("records_patient_created_at_idx").on(table.patientId, table.createdAt),
  check("records_session_count_nonnegative", sql`${table.sessionCount} >= 0`),
  check("records_version_positive", sql`${table.version} > 0`),
]);

export const recordHistory = pgTable("record_history", {
  id: uuid("id").primaryKey().defaultRandom(),
  recordId: uuid("record_id").notNull().references(() => records.id),
  version: integer("version").notNull(),
  snapshot: jsonb("snapshot").$type<Record<string, unknown>>().notNull(),
  actorId: text("actor_id").references(() => profiles.id),
  sourceAssignmentId: uuid("source_assignment_id").references(() => assignments.id),
  createdAt: dateTime("created_at").notNull().defaultNow(),
}, (table) => [
  uniqueIndex("record_history_record_version_uidx").on(table.recordId, table.version),
  check("record_history_version_positive", sql`${table.version} > 0`),
  check("record_history_snapshot_object", sql`jsonb_typeof(${table.snapshot}) = 'object'`),
  check("record_history_actor_or_backfill", sql`${table.actorId} is not null or
    (${table.version} = 1 and ${table.sourceAssignmentId} is not null)`),
]);

export const auditEvents = pgTable("audit_events", {
  id: uuid("id").primaryKey().defaultRandom(),
  actorId: text("actor_id").references(() => profiles.id),
  action: text("action").notNull(),
  resourceType: text("resource_type").notNull(),
  resourceId: text("resource_id"),
  outcome: auditOutcome("outcome").notNull(),
  sourceAssignmentId: uuid("source_assignment_id").references(() => assignments.id),
  createdAt: dateTime("created_at").notNull().defaultNow(),
}, (table) => [
  index("audit_events_actor_created_at_idx").on(table.actorId, table.createdAt),
  index("audit_events_resource_created_at_idx").on(table.resourceType, table.resourceId, table.createdAt),
  check("audit_events_actor_or_backfill", sql`${table.actorId} is not null or
    (${table.action} = 'record.initial_backfill' and ${table.resourceType} = 'record'
    and ${table.resourceId} is not null and ${table.outcome} = 'allowed'
    and ${table.sourceAssignmentId} is not null)`),
]);
