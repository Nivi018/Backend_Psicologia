import { and, eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createCredentialAccount } from "../../src/modules/identity/accounts.js";
import {
  DEMO_ACCOUNTS, DEMO_PENDING_INVITATIONS, getDemoSeedDatabaseUrl, seedDemoData,
} from "../../src/modules/identity/seed-demo.js";
import { appointments, assignments, patientInvitations, profiles, recordHistory, records, staffInvitations, user } from "../../src/db/schema.js";
import { createHttpFixture, error, json } from "./http.js";
import { createTestDatabase } from "./postgres.js";

const testDatabaseUrl = process.env.TEST_DATABASE_URL;
const fixtureUsers = Object.values(DEMO_ACCOUNTS);
const fixtureUserIds = fixtureUsers.map(({ id }) => id);

describe("guardas del seed de demostración", () => {
  it("solo autoriza development en la base local reservada", () => {
    expect(getDemoSeedDatabaseUrl(
      "development",
      "postgresql://app:app@127.0.0.1:5432/psicologia_dev",
      "postgresql://migrator:migrator@127.0.0.1:5432/psicologia_dev",
    )).toBe("postgresql://migrator:migrator@127.0.0.1:5432/psicologia_dev");
    for (const [mode, appUrl, migrationUrl] of [
      ["production", "postgresql://app:app@127.0.0.1:5432/psicologia_dev",
        "postgresql://migrator:migrator@127.0.0.1:5432/psicologia_dev"],
      ["development", "postgresql://app:app@example.test:5432/psicologia_dev",
        "postgresql://migrator:migrator@127.0.0.1:5432/psicologia_dev"],
      ["development", "postgresql://app:app@127.0.0.1:5432/psicologia_other",
        "postgresql://migrator:migrator@127.0.0.1:5432/psicologia_other"],
      ["development", "postgresql://app:app@127.0.0.1:5432/psicologia_dev",
        "postgresql://migrator:migrator@example.test:5432/psicologia_dev"],
      ["development", "postgresql://app:app@127.0.0.1:5432/psicologia_dev",
        "postgresql://migrator:migrator@127.0.0.1:5433/psicologia_dev"],
      ["development", "postgresql://app:app@127.0.0.1:5432/psicologia_dev?sslmode=require",
        "postgresql://migrator:migrator@127.0.0.1:5432/psicologia_dev"],
    ] as const) {
      expect(() => getDemoSeedDatabaseUrl(mode, appUrl, migrationUrl)).toThrow(/solo se permite/);
    }
  });
});

describe.skipIf(testDatabaseUrl === undefined)("seed local de demostración", () => {
  let database: Awaited<ReturnType<typeof createTestDatabase>>;

  beforeAll(async () => {
    database = await createTestDatabase(testDatabaseUrl);
  });

  afterAll(async () => {
    await database?.close();
  });

  it("restaura el escenario completo sin duplicar ni alterar cuentas ajenas, y comprueba roles e invitaciones", async () => {
    const unrelated = {
      email: "cuenta-ajena-seed@example.test",
      password: "Contrasena-Ficticia-123!",
      givenName: "Cuenta ajena",
      familyName: "Preservada",
    };
    const unrelatedAccount = await createCredentialAccount(database.db, unrelated, "patient");
    expect(unrelatedAccount).toBeTruthy();

    const result = await seedDemoData(database.db);
    expect(result).toEqual({
      accounts: 6,
      pendingInvitations: 2,
      assignments: 4,
      appointments: 6,
      records: 4,
      auditEvents: 15,
    });

    const http = createHttpFixture(database.db);
    expect(new Set(fixtureUsers.map(({ password }) => password)).size).toBe(fixtureUsers.length);
    for (const fixture of fixtureUsers) {
      const signedIn = await http.signIn(fixture);
      const profile = await json<{ id: string; role: string; email: string }>(
        await http.request("/api/v1/me", { cookie: signedIn.cookie }), 200,
      );
      expect(profile).toMatchObject({ id: fixture.id, role: fixture.role, email: fixture.email });
    }

    const adminSession = await http.signIn(DEMO_ACCOUNTS.admin);
    await error(await http.request("/api/v1/records", { cookie: adminSession.cookie }), 403, "FORBIDDEN");
    const adminPatients = await json<{ items: { id: string }[] }>(
      await http.request("/api/v1/admin/patients?limit=20&offset=0", { cookie: adminSession.cookie }), 200,
    );
    expect(adminPatients.items).toHaveLength(4);
    const patientSession = await http.signIn(DEMO_ACCOUNTS.patientAna);
    await error(await http.request("/api/v1/records", { cookie: patientSession.cookie }), 403, "FORBIDDEN");
    const clinicianSession = await http.signIn(DEMO_ACCOUNTS.clinicianAna);
    const visibleRecords = await json<{ items: { patientId: string }[] }>(
      await http.request(`/api/v1/records?patientId=${DEMO_ACCOUNTS.patientAna.id}&includeArchived=true`, {
        cookie: clinicianSession.cookie,
      }), 200,
    );
    expect(visibleRecords.items).toHaveLength(2);
    const secondClinicianSession = await http.signIn(DEMO_ACCOUNTS.clinicianLuis);
    const secondClinicianAssignments = await json<{ patientId: string }[]>(
      await http.request("/api/v1/me/assignments", { cookie: secondClinicianSession.cookie }), 200,
    );
    expect(secondClinicianAssignments.map(({ patientId }) => patientId)).toEqual([
      DEMO_ACCOUNTS.patientBruno.id,
    ]);
    const patientAppointments = await json<{ items: { patientId: string; status: string }[] }>(
      await http.request("/api/v1/appointments?limit=20&offset=0", { cookie: patientSession.cookie }), 200,
    );
    expect(patientAppointments.items).toHaveLength(3);
    expect(patientAppointments.items.every(({ patientId }) => patientId === DEMO_ACCOUNTS.patientAna.id)).toBe(true);
    await error(
      await http.request(`/api/v1/records?patientId=${DEMO_ACCOUNTS.patientUnassigned.id}`, {
        cookie: clinicianSession.cookie,
      }),
      403,
      "ASSIGNMENT_REQUIRED",
    );

    const registration = await http.request("/api/v1/patients/register", {
      method: "POST",
      body: {
        email: DEMO_PENDING_INVITATIONS.patient.email,
        givenName: "Invitada ficticia",
        familyName: "Activada",
        controlNumber: DEMO_PENDING_INVITATIONS.patient.controlNumber,
        invitationToken: DEMO_PENDING_INVITATIONS.patient.token,
        password: "Invitada-Paciente-2026!",
      },
    });
    expect(registration.response.status).toBe(201);
    const staffRegistration = await http.request("/api/v1/staff/register", {
      method: "POST",
      body: {
        email: DEMO_PENDING_INVITATIONS.staff.email,
        givenName: "Profesional invitado",
        familyName: "Ficticio",
        invitationToken: DEMO_PENDING_INVITATIONS.staff.token,
        password: "Invitado-Profesional-2026!",
      },
    });
    expect(staffRegistration.response.status).toBe(201);

    const restored = await seedDemoData(database.db);
    expect(restored).toEqual(result);
    expect(await database.db.select({ id: user.id }).from(user)
      .where(eq(user.email, DEMO_PENDING_INVITATIONS.patient.email))).toHaveLength(0);
    expect(await database.db.select({ id: user.id }).from(user)
      .where(eq(user.email, DEMO_PENDING_INVITATIONS.staff.email))).toHaveLength(0);
    const demoProfiles = await database.db.select({ id: profiles.id }).from(profiles)
      .where(inArray(profiles.id, fixtureUserIds));
    expect(demoProfiles).toHaveLength(6);
    const demoAppointments = await database.db.select({ id: appointments.id }).from(appointments)
      .where(orFixtureParticipant());
    expect(demoAppointments).toHaveLength(6);
    const demoRecords = await database.db.select({ id: records.id }).from(records).where(inArray(records.patientId, [
      DEMO_ACCOUNTS.patientAna.id, DEMO_ACCOUNTS.patientBruno.id, DEMO_ACCOUNTS.patientUnassigned.id,
    ]));
    expect(demoRecords).toHaveLength(4);
    expect(await database.db.select({ id: recordHistory.id }).from(recordHistory)
      .where(inArray(recordHistory.recordId, demoRecords.map(({ id }) => id)))).toHaveLength(7);
    expect(await database.db.select({ id: assignments.id }).from(assignments).where(orAssignments()))
      .toHaveLength(4);
    expect(await database.db.select({ id: patientInvitations.id }).from(patientInvitations)
      .where(eq(patientInvitations.email, DEMO_PENDING_INVITATIONS.patient.email))).toHaveLength(1);
    expect(await database.db.select({ id: staffInvitations.id }).from(staffInvitations)
      .where(eq(staffInvitations.email, DEMO_PENDING_INVITATIONS.staff.email))).toHaveLength(1);
    expect(await database.db.select({ id: user.id }).from(user).where(eq(user.email, unrelated.email))).toHaveLength(1);
    const unrelatedSession = await http.signIn(unrelated);
    expect(await json<{ email: string }>(
      await http.request("/api/v1/me", { cookie: unrelatedSession.cookie }), 200,
    )).toMatchObject({ email: unrelated.email });
  });
});

function orFixtureParticipant() {
  return and(
    inArray(appointments.patientId, fixtureUserIds),
    inArray(appointments.clinicianId, fixtureUserIds),
  );
}

function orAssignments() {
  return inArray(assignments.patientId, [
    DEMO_ACCOUNTS.patientAna.id, DEMO_ACCOUNTS.patientBruno.id, DEMO_ACCOUNTS.patientUnassigned.id,
  ]);
}
