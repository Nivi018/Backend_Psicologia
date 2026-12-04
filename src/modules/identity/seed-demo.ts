import { createHash } from "node:crypto";
import { and, eq, inArray, or, sql } from "drizzle-orm";
import type { Database } from "../../db/index.js";
import {
  account, appointments, assignments, auditEvents, patientInvitations, profiles, recordHistory, records,
  session, staffInvitations, user, verification,
} from "../../db/schema.js";
import { hashPassword } from "./accounts.js";

const uuid = (number: number) => `00000000-0000-4000-8000-${number.toString(16).padStart(12, "0")}`;
const day = 24 * 60 * 60 * 1000;

export const DEMO_PATIENT_INVITATION = `P${"A".repeat(42)}`;
export const DEMO_STAFF_INVITATION = `S${"B".repeat(42)}`;

const commonProfile = {
  phone: null,
  sex: null,
  age: null,
  maritalStatus: null,
  address: null,
  program: null,
  modality: null,
  semester: null,
};

export const DEMO_ACCOUNTS = {
  admin: {
    id: uuid(1), role: "admin", email: "seed.admin@psicologia.test",
    givenName: "Administración", familyName: "Demo", controlNumber: null,
    password: "SeedAdmin-2026!Local", profile: commonProfile,
  },
  clinicianAna: {
    id: uuid(2), role: "clinician", email: "seed.profesional.ana@psicologia.test",
    givenName: "Ana", familyName: "Profesional Demo", controlNumber: null,
    password: "SeedAna-Clinica-2026!", profile: commonProfile,
  },
  clinicianLuis: {
    id: uuid(3), role: "clinician", email: "seed.profesional.luis@psicologia.test",
    givenName: "Luis", familyName: "Profesional Demo", controlNumber: null,
    password: "SeedLuis-Clinica-2026!", profile: commonProfile,
  },
  patientAna: {
    id: uuid(4), role: "patient", email: "seed.estudiante.ana@psicologia.test",
    givenName: "Ana", familyName: "Estudiante Demo", controlNumber: "SEED-EST-001",
    password: "SeedAna-Estudiante-2026!",
    profile: { ...commonProfile, age: 20, program: "Psicología", modality: "Presencial", semester: 4 },
  },
  patientBruno: {
    id: uuid(5), role: "patient", email: "seed.estudiante.bruno@psicologia.test",
    givenName: "Bruno", familyName: "Estudiante Demo", controlNumber: "SEED-EST-002",
    password: "SeedBruno-Estudiante-2026!",
    profile: { ...commonProfile, age: 22, program: "Psicología", modality: "En línea", semester: 6 },
  },
  patientUnassigned: {
    id: uuid(6), role: "patient", email: "seed.estudiante.sin-asignacion@psicologia.test",
    givenName: "Sofía", familyName: "Sin Asignación Demo", controlNumber: "SEED-EST-003",
    password: "SeedSofia-SinAsignacion-2026!",
    profile: { ...commonProfile, age: 19, program: "Psicología", modality: "Presencial", semester: 2 },
  },
} as const;

type DemoAccount = (typeof DEMO_ACCOUNTS)[keyof typeof DEMO_ACCOUNTS];
type DemoRole = DemoAccount["role"];
type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];
type SeedConnection = Database | Transaction;

export const DEMO_PENDING_INVITATIONS = {
  patient: {
    id: uuid(601), email: "seed.invitacion.estudiante@psicologia.test",
    controlNumber: "SEED-PENDIENTE-001", token: DEMO_PATIENT_INVITATION, role: "patient",
  },
  staff: {
    id: uuid(602), email: "seed.invitacion.profesional@psicologia.test",
    token: DEMO_STAFF_INVITATION, role: "clinician",
  },
} as const;

const fixtureAccountIds = Object.values(DEMO_ACCOUNTS).map(({ id }) => id);
const patientIds = [
  DEMO_ACCOUNTS.patientAna.id,
  DEMO_ACCOUNTS.patientBruno.id,
  DEMO_ACCOUNTS.patientUnassigned.id,
];
const adminId = DEMO_ACCOUNTS.admin.id;

const assignmentIds = {
  ana: uuid(301),
  brunoAna: uuid(302),
  brunoLuis: uuid(303),
  revoked: uuid(304),
};
const recordIds = {
  anaActive: uuid(401),
  anaArchived: uuid(402),
  brunoActive: uuid(403),
  unassignedArchived: uuid(404),
};
const appointmentIds = {
  anaRequested: uuid(501),
  anaConfirmed: uuid(502),
  anaCancelled: uuid(503),
  brunoConfirmed: uuid(504),
  brunoOtherClinicianRequested: uuid(505),
  unassignedCancelled: uuid(506),
};
const invitationIds = [DEMO_PENDING_INVITATIONS.patient.id, DEMO_PENDING_INVITATIONS.staff.id];

function atDay(now: Date, offset: number, hour = 16) {
  const date = new Date(now);
  date.setUTCDate(date.getUTCDate() + offset);
  date.setUTCHours(hour, 0, 0, 0);
  return date;
}

function tokenHash(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

function unique(values: string[]) {
  return [...new Set(values)];
}

function recordSnapshot(record: typeof records.$inferInsert) {
  if (!record.id || !record.patientId || !record.createdAt || !record.updatedAt) {
    throw new Error("El seed requiere datos completos para la instantánea del expediente.");
  }
  return {
    id: record.id,
    patientId: record.patientId,
    sessionCount: record.sessionCount ?? 0,
    consultationReason: record.consultationReason ?? null,
    triggers: record.triggers ?? null,
    orientationPlan: record.orientationPlan ?? null,
    followUp: record.followUp ?? null,
    version: record.version ?? 1,
    archivedAt: record.archivedAt?.toISOString() ?? null,
    createdAt: record.createdAt.toISOString(),
    updatedAt: record.updatedAt.toISOString(),
  };
}

function makeAuditRows(now: Date) {
  const rows: (typeof auditEvents.$inferInsert)[] = [];
  function add(action: string, resourceType: string, resourceId: string, actorId = adminId, sourceAssignmentId?: string) {
    rows.push({
      id: uuid(901 + rows.length),
      actorId,
      action,
      resourceType,
      resourceId,
      outcome: "allowed",
      sourceAssignmentId,
      createdAt: now,
    });
  }

  for (const id of Object.values(assignmentIds)) add("assign", "assignment", id);
  add("revoke", "assignment", assignmentIds.revoked);
  add("record.initial_open", "record", recordIds.anaActive, adminId, assignmentIds.ana);
  add("record.update", "record", recordIds.anaActive, DEMO_ACCOUNTS.clinicianAna.id);
  add("record.create", "record", recordIds.anaArchived, DEMO_ACCOUNTS.clinicianAna.id);
  add("record.archive", "record", recordIds.anaArchived, DEMO_ACCOUNTS.clinicianAna.id);
  add("record.initial_open", "record", recordIds.brunoActive, adminId, assignmentIds.brunoAna);
  add("record.initial_open", "record", recordIds.unassignedArchived, adminId, assignmentIds.revoked);
  add("record.update", "record", recordIds.unassignedArchived, DEMO_ACCOUNTS.clinicianLuis.id);
  add("record.archive", "record", recordIds.unassignedArchived, DEMO_ACCOUNTS.clinicianLuis.id);
  add("issue", "patient_invitation", DEMO_PENDING_INVITATIONS.patient.id);
  add("issue", "staff_invitation", DEMO_PENDING_INVITATIONS.staff.id);
  return rows;
}

function appointmentRows(now: Date): (typeof appointments.$inferInsert)[] {
  const startsAt = (offset: number) => atDay(now, offset);
  const endsAt = (offset: number) => new Date(startsAt(offset).getTime() + 60 * 60 * 1000);
  const createdAt = atDay(now, -1, 15);
  return [
    { id: appointmentIds.anaRequested, patientId: DEMO_ACCOUNTS.patientAna.id, clinicianId: DEMO_ACCOUNTS.clinicianAna.id,
      title: "Sesión de orientación · Presencial", sessionNumber: null, startsAt: startsAt(2), endsAt: endsAt(2),
      status: "requested", createdAt, updatedAt: createdAt },
    { id: appointmentIds.anaConfirmed, patientId: DEMO_ACCOUNTS.patientAna.id, clinicianId: DEMO_ACCOUNTS.clinicianAna.id,
      title: "Sesión de orientación · En línea", sessionNumber: 2, startsAt: startsAt(4), endsAt: endsAt(4),
      status: "confirmed", createdAt, updatedAt: createdAt },
    { id: appointmentIds.anaCancelled, patientId: DEMO_ACCOUNTS.patientAna.id, clinicianId: DEMO_ACCOUNTS.clinicianAna.id,
      title: "Sesión anterior · Presencial", sessionNumber: 1, startsAt: startsAt(-7), endsAt: endsAt(-7),
      status: "cancelled", createdAt, updatedAt: createdAt },
    { id: appointmentIds.brunoConfirmed, patientId: DEMO_ACCOUNTS.patientBruno.id, clinicianId: DEMO_ACCOUNTS.clinicianAna.id,
      title: "Sesión de orientación · Presencial", sessionNumber: 1, startsAt: startsAt(3), endsAt: endsAt(3),
      status: "confirmed", createdAt, updatedAt: createdAt },
    { id: appointmentIds.brunoOtherClinicianRequested, patientId: DEMO_ACCOUNTS.patientBruno.id, clinicianId: DEMO_ACCOUNTS.clinicianLuis.id,
      title: "Sesión de orientación · En línea", sessionNumber: null, startsAt: startsAt(5), endsAt: endsAt(5),
      status: "requested", createdAt, updatedAt: createdAt },
    { id: appointmentIds.unassignedCancelled, patientId: DEMO_ACCOUNTS.patientUnassigned.id,
      clinicianId: DEMO_ACCOUNTS.clinicianLuis.id, title: "Cita histórica · Presencial", sessionNumber: 3,
      startsAt: startsAt(-14), endsAt: endsAt(-14), status: "cancelled", createdAt, updatedAt: createdAt },
  ];
}

type HistoryVersion = {
  version: number;
  sessionCount: number;
  consultationReason: string | null;
  triggers: string | null;
  orientationPlan: string | null;
  followUp: string | null;
  updatedAt: Date;
  archivedAt: Date | null;
  actorId: string;
  sourceAssignmentId?: string;
};

type RecordFixture = {
  id: string;
  patientId: string;
  createdAt: Date;
  current: HistoryVersion;
  versions: HistoryVersion[];
};

function recordFixtures(now: Date): RecordFixture[] {
  const anaCreated = atDay(now, -45, 16);
  const anaUpdated = atDay(now, -3, 16);
  const archivedCreated = atDay(now, -60, 16);
  const archivedAt = atDay(now, -20, 16);
  const brunoCreated = atDay(now, -4, 16);
  const historicalCreated = atDay(now, -100, 16);
  const historicalUpdated = atDay(now, -30, 16);
  const initial = (actorId: string, sourceAssignmentId?: string): HistoryVersion => ({
    version: 1, sessionCount: 0, consultationReason: null, triggers: null,
    orientationPlan: null, followUp: null, updatedAt: anaCreated, archivedAt: null, actorId, sourceAssignmentId,
  });
  const anaVersion1 = initial(DEMO_ACCOUNTS.clinicianAna.id, assignmentIds.ana);
  const anaVersion2: HistoryVersion = {
    version: 2, sessionCount: 2, consultationReason: "Motivo ficticio de orientación académica.",
    triggers: "Situación escolar ficticia.", orientationPlan: "Acuerdos de acompañamiento ficticios.",
    followUp: "Revisar estrategias en la próxima sesión ficticia.", updatedAt: anaUpdated, archivedAt: null,
    actorId: DEMO_ACCOUNTS.clinicianAna.id,
  };
  const archivedVersion1: HistoryVersion = {
    ...initial(DEMO_ACCOUNTS.clinicianAna.id),
    updatedAt: archivedCreated,
    consultationReason: "Expediente ficticio archivado para probar filtros.",
  };
  const archivedVersion2: HistoryVersion = {
    ...archivedVersion1,
    version: 2,
    updatedAt: archivedAt,
    archivedAt,
    actorId: DEMO_ACCOUNTS.clinicianAna.id,
    followUp: "Archivado como parte del escenario de demostración.",
  };
  const brunoVersion1: HistoryVersion = {
    ...initial(DEMO_ACCOUNTS.clinicianAna.id, assignmentIds.brunoAna),
    updatedAt: brunoCreated,
  };
  const historicalVersion1: HistoryVersion = {
    ...initial(DEMO_ACCOUNTS.clinicianLuis.id, assignmentIds.revoked),
    updatedAt: historicalCreated,
    consultationReason: "Registro histórico ficticio.",
  };
  const historicalVersion2: HistoryVersion = {
    ...historicalVersion1,
    version: 2,
    updatedAt: historicalUpdated,
    archivedAt: historicalUpdated,
    followUp: "Archivo ficticio previo a revocar la asignación.",
  };

  return [
    { id: recordIds.anaActive, patientId: DEMO_ACCOUNTS.patientAna.id, createdAt: anaCreated,
      current: anaVersion2, versions: [anaVersion1, anaVersion2] },
    { id: recordIds.anaArchived, patientId: DEMO_ACCOUNTS.patientAna.id, createdAt: archivedCreated,
      current: archivedVersion2, versions: [archivedVersion1, archivedVersion2] },
    { id: recordIds.brunoActive, patientId: DEMO_ACCOUNTS.patientBruno.id, createdAt: brunoCreated,
      current: brunoVersion1, versions: [brunoVersion1] },
    { id: recordIds.unassignedArchived, patientId: DEMO_ACCOUNTS.patientUnassigned.id, createdAt: historicalCreated,
      current: historicalVersion2, versions: [historicalVersion1, historicalVersion2] },
  ];
}

async function assertFixtureIdentityOwnership(db: SeedConnection) {
  for (const [index, fixture] of Object.values(DEMO_ACCOUNTS).entries()) {
    const [existing] = await db.select({ id: user.id }).from(user).where(eq(user.email, fixture.email)).limit(1);
    if (existing && existing.id !== fixture.id) {
      throw new Error(`El correo reservado para el seed ya pertenece a otra identidad: ${fixture.email}`);
    }
    const [existingProfile] = await db.select({ role: profiles.role }).from(profiles).where(eq(profiles.id, fixture.id)).limit(1);
    if (existingProfile && existingProfile.role !== fixture.role) {
      throw new Error(`El ID reservado para ${fixture.email} ya tiene otro rol.`);
    }
    const [existingCredential] = await db.select({ userId: account.userId }).from(account)
      .where(eq(account.id, uuid(101 + index))).limit(1);
    if (existingCredential && existingCredential.userId !== fixture.id) {
      throw new Error(`El ID reservado para las credenciales de ${fixture.email} ya está ocupado.`);
    }
    const [existingProviderAccount] = await db.select({ userId: account.userId }).from(account).where(and(
      eq(account.providerId, "credential"),
      eq(account.accountId, fixture.id),
    )).limit(1);
    if (existingProviderAccount && existingProviderAccount.userId !== fixture.id) {
      throw new Error(`La identidad de credenciales de ${fixture.email} ya pertenece a otra cuenta.`);
    }
  }

  for (const invitation of Object.values(DEMO_PENDING_INVITATIONS)) {
    const [existing] = await db.select({ id: user.id }).from(user).where(eq(user.email, invitation.email)).limit(1);
    if (existing) {
      const [existingProfile] = await db.select({ role: profiles.role }).from(profiles).where(eq(profiles.id, existing.id)).limit(1);
      if (existingProfile?.role !== invitation.role) {
        throw new Error(`La cuenta asociada a la invitación reservada tiene un rol incompatible: ${invitation.email}`);
      }
    }
  }
}

async function removePreviousFixture(db: SeedConnection) {
  const invitationEmails = Object.values(DEMO_PENDING_INVITATIONS).map(({ email }) => email);
  const pendingUsers = await db.select({ id: user.id, email: user.email }).from(user)
    .where(inArray(user.email, invitationEmails));
  const allAccountIds = unique([...fixtureAccountIds, ...pendingUsers.map(({ id }) => id)]);
  const patientAccountIds = unique([
    ...patientIds,
    ...pendingUsers.filter(({ email }) => email === DEMO_PENDING_INVITATIONS.patient.email).map(({ id }) => id),
  ]);
  const oldAssignments = await db.select({ id: assignments.id }).from(assignments).where(or(
    inArray(assignments.patientId, allAccountIds),
    inArray(assignments.clinicianId, allAccountIds),
  ));
  const oldRecords = await db.select({ id: records.id }).from(records).where(inArray(records.patientId, patientAccountIds));
  const oldAppointments = await db.select({ id: appointments.id }).from(appointments).where(or(
    inArray(appointments.patientId, allAccountIds),
    inArray(appointments.clinicianId, allAccountIds),
  ));
  const oldPatientInvitations = await db.select({ id: patientInvitations.id }).from(patientInvitations)
    .where(inArray(patientInvitations.email, invitationEmails));
  const oldStaffInvitations = await db.select({ id: staffInvitations.id }).from(staffInvitations)
    .where(inArray(staffInvitations.email, invitationEmails));

  const allAssignmentIds = unique([...Object.values(assignmentIds), ...oldAssignments.map(({ id }) => id)]);
  const allRecordIds = unique([...Object.values(recordIds), ...oldRecords.map(({ id }) => id)]);
  const allAppointmentIds = unique([...Object.values(appointmentIds), ...oldAppointments.map(({ id }) => id)]);
  const allInvitationIds = unique([
    ...invitationIds,
    ...oldPatientInvitations.map(({ id }) => id),
    ...oldStaffInvitations.map(({ id }) => id),
  ]);
  const resourceIds = unique([...allAssignmentIds, ...allRecordIds, ...allAppointmentIds, ...allInvitationIds]);

  await db.delete(auditEvents).where(or(
    inArray(auditEvents.resourceId, resourceIds),
    inArray(auditEvents.sourceAssignmentId, allAssignmentIds),
    pendingUsers.length ? inArray(auditEvents.actorId, pendingUsers.map(({ id }) => id)) : undefined,
  ));
  await db.delete(recordHistory).where(or(
    inArray(recordHistory.recordId, allRecordIds),
    inArray(recordHistory.sourceAssignmentId, allAssignmentIds),
  ));
  await db.delete(appointments).where(or(
    inArray(appointments.id, allAppointmentIds),
    inArray(appointments.patientId, allAccountIds),
    inArray(appointments.clinicianId, allAccountIds),
  ));
  await db.delete(records).where(or(
    inArray(records.id, allRecordIds),
    inArray(records.patientId, patientAccountIds),
  ));
  await db.delete(assignments).where(or(
    inArray(assignments.id, allAssignmentIds),
    inArray(assignments.patientId, allAccountIds),
    inArray(assignments.clinicianId, allAccountIds),
  ));
  await db.delete(patientInvitations).where(or(
    inArray(patientInvitations.id, allInvitationIds),
    inArray(patientInvitations.email, invitationEmails),
  ));
  await db.delete(staffInvitations).where(or(
    inArray(staffInvitations.id, allInvitationIds),
    inArray(staffInvitations.email, invitationEmails),
  ));
  await db.delete(session).where(inArray(session.userId, allAccountIds));
  await db.delete(verification).where(or(
    inArray(verification.identifier, [...Object.values(DEMO_ACCOUNTS).map(({ email }) => email), ...invitationEmails]),
    inArray(verification.identifier, allAccountIds),
  ));

  if (pendingUsers.length) {
    await db.delete(profiles).where(inArray(profiles.id, pendingUsers.map(({ id }) => id)));
    await db.delete(user).where(inArray(user.id, pendingUsers.map(({ id }) => id)));
  }
}

async function upsertDemoAccounts(db: SeedConnection, now: Date, passwordHashes: ReadonlyMap<string, string>) {
  const stableCreatedAt = new Date("2025-01-15T18:00:00.000Z");
  for (const [index, fixture] of Object.values(DEMO_ACCOUNTS).entries()) {
    const password = passwordHashes.get(fixture.id);
    if (!password) throw new Error(`Falta la contraseña del usuario demo ${fixture.email}.`);
    const values: typeof user.$inferInsert = {
      id: fixture.id,
      name: `${fixture.givenName} ${fixture.familyName}`,
      email: fixture.email,
      emailVerified: false,
      createdAt: stableCreatedAt,
      updatedAt: now,
    };
    await db.insert(user).values(values).onConflictDoUpdate({
      target: user.id,
      set: { name: values.name, email: values.email, emailVerified: false, updatedAt: now },
    });

    await db.insert(profiles).values({
      ...fixture.profile,
      id: fixture.id,
      role: fixture.role as DemoRole,
      controlNumber: fixture.controlNumber,
      givenName: fixture.givenName,
      familyName: fixture.familyName,
      lastAppointmentSessionNumber: fixture.id === DEMO_ACCOUNTS.patientAna.id ? 2
        : fixture.id === DEMO_ACCOUNTS.patientBruno.id ? 1
          : fixture.id === DEMO_ACCOUNTS.patientUnassigned.id ? 3 : 0,
      createdAt: stableCreatedAt,
    }).onConflictDoUpdate({
      target: profiles.id,
      set: {
        role: fixture.role as DemoRole,
        controlNumber: fixture.controlNumber,
        givenName: fixture.givenName,
        familyName: fixture.familyName,
        ...fixture.profile,
        lastAppointmentSessionNumber: fixture.id === DEMO_ACCOUNTS.patientAna.id ? 2
          : fixture.id === DEMO_ACCOUNTS.patientBruno.id ? 1
            : fixture.id === DEMO_ACCOUNTS.patientUnassigned.id ? 3 : 0,
      },
    });

    const accountId = uuid(101 + index);
    await db.insert(account).values({
      id: accountId,
      accountId: fixture.id,
      providerId: "credential",
      userId: fixture.id,
      password,
      createdAt: stableCreatedAt,
      updatedAt: now,
    }).onConflictDoUpdate({
      target: [account.providerId, account.accountId],
      set: { userId: fixture.id, password, updatedAt: now },
    });
  }
}

export async function seedDemoData(db: Database, now = new Date()) {
  const passwordHashes = new Map<string, string>();
  for (const fixture of Object.values(DEMO_ACCOUNTS)) {
    passwordHashes.set(fixture.id, await hashPassword(fixture.password));
  }
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('psicologia:seed-demo'))`);
    await assertFixtureIdentityOwnership(tx);
    await removePreviousFixture(tx);
    await upsertDemoAccounts(tx, now, passwordHashes);

    const assignedAt = atDay(now, -40, 16);
    const revokedAt = atDay(now, -12, 16);
    await tx.insert(assignments).values([
      { id: assignmentIds.ana, patientId: DEMO_ACCOUNTS.patientAna.id, clinicianId: DEMO_ACCOUNTS.clinicianAna.id,
        assignedBy: adminId, assignedAt },
      { id: assignmentIds.brunoAna, patientId: DEMO_ACCOUNTS.patientBruno.id, clinicianId: DEMO_ACCOUNTS.clinicianAna.id,
        assignedBy: adminId, assignedAt },
      { id: assignmentIds.brunoLuis, patientId: DEMO_ACCOUNTS.patientBruno.id, clinicianId: DEMO_ACCOUNTS.clinicianLuis.id,
        assignedBy: adminId, assignedAt },
      { id: assignmentIds.revoked, patientId: DEMO_ACCOUNTS.patientUnassigned.id,
        clinicianId: DEMO_ACCOUNTS.clinicianLuis.id, assignedBy: adminId, assignedAt,
        revokedAt, revokedBy: adminId },
    ]);

    const fixtures = recordFixtures(now);
    for (const [fixtureIndex, fixture] of fixtures.entries()) {
      const current = fixture.current;
      const row: typeof records.$inferInsert = {
        id: fixture.id,
        patientId: fixture.patientId,
        sessionCount: current.sessionCount,
        consultationReason: current.consultationReason,
        triggers: current.triggers,
        orientationPlan: current.orientationPlan,
        followUp: current.followUp,
        version: current.version,
        archivedAt: current.archivedAt,
        createdAt: fixture.createdAt,
        updatedAt: current.updatedAt,
      };
      await tx.insert(records).values(row);
      await tx.insert(recordHistory).values(fixture.versions.map((version, versionIndex) => {
        const snapshotRow = {
          ...row,
          sessionCount: version.sessionCount,
          consultationReason: version.consultationReason,
          triggers: version.triggers,
          orientationPlan: version.orientationPlan,
          followUp: version.followUp,
          version: version.version,
          archivedAt: version.archivedAt,
          updatedAt: version.updatedAt,
        };
        return {
          id: uuid(801 + fixtureIndex * 10 + versionIndex),
          recordId: fixture.id,
          version: version.version,
          snapshot: recordSnapshot(snapshotRow),
          actorId: version.actorId,
          sourceAssignmentId: version.sourceAssignmentId,
          createdAt: version.updatedAt,
        };
      }));
    }

    const seededAppointments = appointmentRows(now);
    await tx.insert(appointments).values(seededAppointments);

    const expiresAt = new Date(now.getTime() + 30 * day);
    await tx.insert(patientInvitations).values({
      id: DEMO_PENDING_INVITATIONS.patient.id,
      tokenHash: tokenHash(DEMO_PATIENT_INVITATION),
      email: DEMO_PENDING_INVITATIONS.patient.email,
      controlNumber: DEMO_PENDING_INVITATIONS.patient.controlNumber,
      createdBy: adminId,
      createdAt: now,
      expiresAt,
    });
    await tx.insert(staffInvitations).values({
      id: DEMO_PENDING_INVITATIONS.staff.id,
      tokenHash: tokenHash(DEMO_STAFF_INVITATION),
      email: DEMO_PENDING_INVITATIONS.staff.email,
      createdBy: adminId,
      createdAt: now,
      expiresAt,
    });

    const auditRows = makeAuditRows(now);
    await tx.insert(auditEvents).values(auditRows);
    return {
      accounts: Object.values(DEMO_ACCOUNTS).length,
      pendingInvitations: Object.values(DEMO_PENDING_INVITATIONS).length,
      assignments: Object.values(assignmentIds).length,
      appointments: seededAppointments.length,
      records: fixtures.length,
      auditEvents: auditRows.length,
    };
  });
}

export function getDemoSeedDatabaseUrl(
  nodeEnv: string | undefined,
  databaseUrl: string | undefined,
  migrationDatabaseUrl: string | undefined = databaseUrl,
) {
  let applicationUrl: URL | null;
  let migrationUrl: URL | null;
  try {
    applicationUrl = URL.parse(databaseUrl ?? "");
    migrationUrl = URL.parse(migrationDatabaseUrl ?? "");
  } catch {
    applicationUrl = null;
    migrationUrl = null;
  }
  if (
    nodeEnv !== "development" || !applicationUrl || !migrationUrl
    || !["postgres:", "postgresql:"].includes(applicationUrl.protocol)
    || !["postgres:", "postgresql:"].includes(migrationUrl.protocol)
    || applicationUrl.hostname !== "127.0.0.1" || migrationUrl.hostname !== "127.0.0.1"
    || applicationUrl.port !== migrationUrl.port
    || applicationUrl.pathname !== "/psicologia_dev" || migrationUrl.pathname !== "/psicologia_dev"
    || applicationUrl.search || applicationUrl.hash || migrationUrl.search || migrationUrl.hash
  ) {
    throw new Error(
      "El seed demo solo se permite en development cuando DATABASE_URL y DATABASE_MIGRATION_URL "
      + "apuntan a 127.0.0.1/psicologia_dev.",
    );
  }
  return migrationUrl.href;
}
