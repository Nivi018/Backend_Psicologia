import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createDatabase, type Database } from '../../src/db/index.js';
import { auditEvents, patientInvitations, recordHistory, session } from '../../src/db/schema.js';
import { createCredentialAccount } from '../../src/modules/identity/accounts.js';
import { createHttpFixture, credentials, error, json } from './http.js';
import { createTestDatabase } from './postgres.js';

const base = '/api/v1';
const appointments = `${base}/appointments`;
const records = `${base}/records`;
const admin = `${base}/admin`;
const me = `${base}/me`;
const inviteStaffPath = `${admin}/staff`;
const registerStaffPath = `${base}/staff/register`;

type Id = { id: string };
type Page<T> = { items: T[]; limit: number; offset: number; hasMore: boolean };
type Profile = Id & { role: 'patient' | 'clinician' | 'admin'; email: string; controlNumber: string | null };
type Appointment = Id & {
  patientId: string;
  clinicianId: string;
  status: 'requested' | 'confirmed' | 'cancelled';
  startsAt: string;
  endsAt: string;
};
type ClinicalRecord = Id & { patientId: string; version: number; followUp: string; archivedAt: string | null };

const firstSlot = { startsAt: '2035-05-01T09:00:00-06:00', endsAt: '2035-05-01T10:00:00-06:00' };
const secondSlot = { startsAt: '2035-05-01T10:00:00-06:00', endsAt: '2035-05-01T11:00:00-06:00' };

function appointmentRequest(clinicianId: string, slot = firstSlot) {
  return { ...slot, clinicianId, title: 'Consulta ficticia', sessionNumber: 1 };
}

async function adminFixture(db: Database) {
  const http = createHttpFixture(db);
  const { request, signIn, staffInvitations } = http;
  const account = credentials('administracion');
  const adminProfile = await createCredentialAccount(db, account, 'admin');
  if (!adminProfile) {
    throw new Error('No se pudo crear el administrador inicial para las pruebas.');
  }
  const adminSession = await signIn(account);

  async function invitePatient(input: { email: string; controlNumber: string }) {
    return json<Id & { token: string }>(await request(`${admin}/patient-invitations`, {
      method: 'POST', cookie: adminSession.cookie, body: input,
    }), 201);
  }

  async function patient(label: string) {
    const account = credentials(label);
    const controlNumber = randomUUID();
    const { token } = await invitePatient({ email: account.email, controlNumber });
    await json(await request(`${base}/patients/register`, {
      method: 'POST', body: { ...account, controlNumber, invitationToken: token },
    }), 201);
    const signedIn = await signIn(account);
    const profile = await json<Profile>(await request(me, { cookie: signedIn.cookie }), 200);
    expect(profile).toMatchObject({ role: 'patient', email: account.email, controlNumber });
    return { ...signedIn, ...profile };
  }

  async function clinician(label: string, verifySingleUse = false) {
    const account = credentials(label);
    const issued = await json<Record<string, unknown>>(await request(inviteStaffPath, {
      method: 'POST', cookie: adminSession.cookie, body: { email: account.email },
    }), 201);
    const invitation = staffInvitations.find(({ email }) => email === account.email);
    if (!invitation) {
      throw new Error('No llegó la invitación clínica al canal de pruebas.');
    }
    expect(issued).not.toHaveProperty('token');
    expect(JSON.stringify(issued)).not.toContain(invitation.token);
    const body = { ...account, invitationToken: invitation.token };
    if (verifySingleUse) {
      await error(await request(registerStaffPath, {
        method: 'POST', body: { ...body, email: credentials('otro-profesional').email },
      }), 403, 'INVALID_INVITATION');
    }
    await json(await request(registerStaffPath, { method: 'POST', body }), 201);
    if (verifySingleUse) {
      await error(await request(registerStaffPath, { method: 'POST', body }), 403, 'INVALID_INVITATION');
    }
    const signedIn = await signIn(account);
    const profile = await json<Profile>(await request(me, { cookie: signedIn.cookie }), 200);
    expect(profile).toMatchObject({ role: 'clinician', email: account.email });
    return { ...signedIn, ...profile };
  }

  async function assign(patient: Id, clinician: Id) {
    return json<Id>(await request(`${admin}/assignments`, {
      method: 'POST', cookie: adminSession.cookie,
      body: { patientId: patient.id, clinicianId: clinician.id },
    }), 201);
  }

  return { ...http, adminProfile, adminSession, invitePatient, patient, clinician, assign };
}

const testDatabaseUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(testDatabaseUrl === undefined)('API HTTP con PostgreSQL (TEST_DATABASE_URL)', () => {
  let database: Awaited<ReturnType<typeof createTestDatabase>> | undefined;

  beforeAll(async () => {
    database = await createTestDatabase(testDatabaseUrl);
    vi.useFakeTimers({ toFake: ['Date'] });
  }, 30_000);

  afterAll(async () => {
    vi.useRealTimers();
    await database?.close();
  }, 15_000);

  function testDatabase() {
    if (!database) {
      throw new Error('La base de integración no se inicializó.');
    }
    return database;
  }

  it('administra invitaciones de un solo uso, cuentas y asignaciones con proyecciones administrativas', async () => {
    const { db } = testDatabase();
    const {
      request, signIn, adminSession, invitePatient, patient, clinician, assign,
    } = await adminFixture(db);
    const cookie = adminSession.cookie;
    const invited = credentials('invitacion');
    const controlNumber = randomUUID();
    const invitation = { email: invited.email, controlNumber };
    const register = `${base}/patients/register`;

    await error(await request(`${admin}/patient-invitations`, { method: 'POST', body: invitation }), 401);
    await error(await request(register, {
      method: 'POST', body: { ...invited, controlNumber },
    }), 400, 'INVITATION_REQUIRED');
    const expired = await invitePatient(invitation);
    await db.update(patientInvitations)
      .set({ createdAt: new Date('2000-01-01T00:00:00Z'), expiresAt: new Date('2000-01-02T00:00:00Z') })
      .where(eq(patientInvitations.id, expired.id));
    await error(await request(register, {
      method: 'POST', body: { ...invited, controlNumber, invitationToken: expired.token },
    }), 403, 'INVALID_INVITATION');
    const { token } = await invitePatient(invitation);
    expect(token).toEqual(expect.any(String));
    const registration = { ...invited, controlNumber, invitationToken: token };
    await error(await request(register, {
      method: 'POST', body: { ...registration, email: credentials('otro-correo').email },
    }), 403, 'INVALID_INVITATION');
    await error(await request(register, {
      method: 'POST', body: { ...registration, controlNumber: randomUUID() },
    }), 403, 'INVALID_INVITATION');
    const redemptions = await Promise.all([
      request(register, { method: 'POST', body: registration }),
      request(register, { method: 'POST', body: registration }),
    ]);
    expect(redemptions.map(({ response }) => response.status).sort()).toEqual([201, 403]);
    for (const result of redemptions) {
      if (result.response.status === 403) {
        await error(result, 403, 'INVALID_INVITATION');
      }
    }

    const invitedSession = await signIn(invited);
    const own = await json<Profile>(await request(me, { cookie: invitedSession.cookie }), 200);
    expect(own).toMatchObject({ email: invited.email, controlNumber, role: 'patient' });
    expect(own.id).not.toBe(controlNumber);
    const otherPatient = await patient('otro-paciente');
    const staff = await clinician('profesional', true);
    const assignment = await assign(own, staff);

    const patients = await json<Page<Profile>>(await request(`${admin}/patients`, { cookie }), 200);
    expect(patients.items).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: own.id, email: own.email, controlNumber }),
      expect.objectContaining({ id: otherPatient.id }),
    ]));
    const clinicians = await json<Page<Profile>>(await request(`${admin}/staff`, { cookie }), 200);
    expect(clinicians.items).toContainEqual(expect.objectContaining({ id: staff.id, role: 'clinician' }));
    for (const projection of [own, ...patients.items, ...clinicians.items]) {
      for (const privateField of ['password', 'passwordHash', 'token', 'session', 'sessions', 'account']) {
        expect(projection).not.toHaveProperty(privateField);
      }
    }
    const assigned = await json<Page<Id>>(await request(`${admin}/assignments`, { cookie }), 200);
    expect(assigned.items).toContainEqual(expect.objectContaining({
      id: assignment.id, patientId: own.id, clinicianId: staff.id, revokedAt: null,
    }));
    await error(await request(`${admin}/patients`, { cookie: invitedSession.cookie }), 403);
    await error(await request(inviteStaffPath, {
      method: 'POST', cookie: invitedSession.cookie, body: { email: credentials('alta').email },
    }), 403);
    await error(await request(`${admin}/patient-invitations`, {
      method: 'POST', cookie: invitedSession.cookie, body: invitation,
    }), 403);
    await error(await request(`${admin}/assignments/${assignment.id}/revoke`, {
      method: 'POST', cookie: staff.cookie,
    }), 403);
    await json(await request(`${admin}/staff/${staff.id}/sessions`, { method: 'DELETE', cookie }), 200);
    await error(await request(me, { cookie: staff.cookie }), 401);
  }, 20_000);

  it('permite solicitar solo con asignación y gestionar solo al profesional de la cita', async () => {
    const { db } = testDatabase();
    const { request, adminSession, adminProfile, patient, clinician, assign } = await adminFixture(db);
    const first = await patient('titular');
    const other = await patient('otro');
    const staff = await clinician('profesional-propio');
    const otherStaff = await clinician('profesional-ajeno');
    const assignment = await assign(first, staff);
    await assign(other, otherStaff);
    expect(await json(await request(`${me}/assignments`, { cookie: first.cookie }), 200)).toEqual([{
      assignmentId: assignment.id, clinicianId: staff.id,
      givenName: 'profesional-propio', familyName: 'Prueba',
    }]);
    expect(await json(await request(`${me}/assignments`, { cookie: staff.cookie }), 200)).toEqual([{
      assignmentId: assignment.id, patientId: first.id, controlNumber: first.controlNumber,
      givenName: 'titular', familyName: 'Prueba',
    }]);
    await error(await request(`${me}/assignments`, { cookie: adminSession.cookie }), 403);

    await error(await request(appointments), 401);
    await error(await request(appointments, {
      method: 'POST', cookie: first.cookie, body: appointmentRequest(otherStaff.id),
    }), 403, 'ASSIGNMENT_REQUIRED');
    await error(await request(appointments, {
      method: 'POST', cookie: first.cookie,
      body: { ...appointmentRequest(staff.id), endsAt: firstSlot.startsAt },
    }), 422, 'VALIDATION_ERROR');
    const requested = await json<Appointment>(await request(appointments, {
      method: 'POST', cookie: first.cookie, body: appointmentRequest(staff.id),
    }), 201);
    const second = await json<Appointment>(await request(appointments, {
      method: 'POST', cookie: other.cookie, body: appointmentRequest(otherStaff.id),
    }), 201);
    expect(requested).toMatchObject({
      patientId: first.id, clinicianId: staff.id, status: 'requested',
      startsAt: '2035-05-01T15:00:00.000Z', endsAt: '2035-05-01T16:00:00.000Z',
    });
    const path = `${appointments}/${requested.id}`;
    for (const owner of [first, staff]) {
      const list = await json<Page<Appointment>>(await request(`${appointments}?limit=1`, { cookie: owner.cookie }), 200);
      expect(list.items.map(({ id }) => id)).toEqual([requested.id]);
      expect(list).toMatchObject({ limit: 1, offset: 0, hasMore: false });
      await error(await request(`${appointments}/${second.id}`, { cookie: owner.cookie }), 404);
    }
    await error(await request(path, { cookie: other.cookie }), 404);
    await error(await request(`${path}/confirm`, { method: 'POST', cookie: first.cookie }), 403);
    await error(await request(`${path}/confirm`, { method: 'POST', cookie: otherStaff.cookie }), 404);
    await error(await request(appointments, { cookie: adminSession.cookie }), 403);

    const corrections = { title: 'Sesión de orientación', sessionNumber: 2 };
    await error(await request(path, { method: 'PATCH', cookie: first.cookie, body: corrections }), 403);
    expect(await json(await request(path, {
      method: 'PATCH', cookie: staff.cookie, body: corrections,
    }), 200)).toMatchObject({ ...corrections, status: 'requested' });

    const confirm = { method: 'POST', cookie: staff.cookie } as const;
    expect(await json(await request(`${path}/confirm`, confirm), 200)).toMatchObject({ status: 'confirmed' });
    expect(await json(await request(`${path}/reschedule`, { ...confirm, body: secondSlot }), 200)).toMatchObject({
      status: 'confirmed', startsAt: '2035-05-01T16:00:00.000Z', endsAt: '2035-05-01T17:00:00.000Z',
    });
    expect(await json(await request(`${path}/cancel`, confirm), 200)).toMatchObject({ status: 'cancelled' });
    await error(await request(`${path}/confirm`, confirm), 409, 'INVALID_APPOINTMENT_STATE');
    expect(await json(await request(path, { cookie: first.cookie }), 200)).toMatchObject({ status: 'cancelled' });

    const now = vi.getRealSystemTime();
    const hour = 60 * 60 * 1_000;
    const ongoingSlot = {
      startsAt: new Date(now - hour).toISOString(), endsAt: new Date(now + hour).toISOString(),
    };
    const historicalSlot = {
      startsAt: new Date(now - 3 * hour).toISOString(), endsAt: new Date(now - 2 * hour).toISOString(),
    };
    async function requestSlot(slot: typeof firstSlot) {
      return json<Appointment>(await request(appointments, {
        method: 'POST', cookie: first.cookie, body: appointmentRequest(staff.id, slot),
      }), 201);
    }
    const [futureRequested, futureConfirmed, historical, ongoing] = await Promise.all([
      requestSlot(firstSlot), requestSlot(secondSlot), requestSlot(historicalSlot), requestSlot(ongoingSlot),
    ]);
    for (const appointment of [futureConfirmed, historical, ongoing]) {
      await json(await request(`${appointments}/${appointment.id}/confirm`, confirm), 200);
    }
    const revoked = await json(await request(`${admin}/assignments/${assignment.id}/revoke`, {
      method: 'POST', cookie: adminSession.cookie,
    }), 200);
    expect(revoked).toMatchObject({ id: assignment.id, revokedAt: expect.any(String) });
    for (const appointment of [futureRequested, futureConfirmed, ongoing]) {
      const cancelled = await json<Appointment>(await request(`${appointments}/${appointment.id}`, {
        cookie: first.cookie,
      }), 200);
      expect(cancelled).toMatchObject({
        id: appointment.id, status: 'cancelled', startsAt: appointment.startsAt, endsAt: appointment.endsAt,
      });
    }
    expect(await json(await request(`${appointments}/${historical.id}`, { cookie: first.cookie }), 200))
      .toMatchObject({ status: 'confirmed' });
    expect(await json(await request(`${appointments}/${second.id}`, { cookie: other.cookie }), 200))
      .toMatchObject({ status: 'requested' });
    await error(await request(appointments, {
      method: 'POST', cookie: first.cookie, body: appointmentRequest(staff.id),
    }), 403, 'ASSIGNMENT_REQUIRED');
    expect(await json(await request(`${me}/assignments`, { cookie: first.cookie }), 200)).toEqual([]);
    expect(await json(await request(`${me}/assignments`, { cookie: staff.cookie }), 200)).toEqual([]);
    await error(await request(`${appointments}/${futureRequested.id}/confirm`, confirm), 403, 'ASSIGNMENT_REQUIRED');
    const cancelledByRevocation = await db.select({ id: auditEvents.resourceId }).from(auditEvents)
      .where(eq(auditEvents.action, 'cancel_on_assignment_revocation'));
    expect(cancelledByRevocation.map(({ id }) => id).sort()).toEqual([
      futureRequested.id, futureConfirmed.id, ongoing.id,
    ].sort());
    const assignmentAudit = await db.select().from(auditEvents).where(eq(auditEvents.resourceId, assignment.id));
    expect(assignmentAudit).toEqual(expect.arrayContaining([
      expect.objectContaining({ action: 'assign', actorId: adminProfile.id, outcome: 'allowed' }),
      expect.objectContaining({ action: 'revoke', actorId: adminProfile.id, outcome: 'allowed' }),
    ]));
  }, 20_000);

  it('rechaza solapamientos concurrentes y conserva el horario ante una reprogramación fallida', async () => {
    const { request, patient, clinician, assign } = await adminFixture(testDatabase().db);
    const first = await patient('paciente-uno');
    const second = await patient('paciente-dos');
    const staff = await clinician('agenda-uno');
    const otherStaff = await clinician('agenda-dos');
    await assign(first, staff);
    await assign(second, staff);
    await assign(first, otherStaff);

    const concurrent = await Promise.all([first, second].map(({ cookie }) => request(appointments, {
      method: 'POST', cookie, body: appointmentRequest(staff.id),
    })));
    expect(concurrent.map(({ response }) => response.status).sort()).toEqual([201, 409]);
    for (const result of concurrent) {
      if (result.response.status === 409) {
        await error(result, 409, 'APPOINTMENT_OVERLAP');
      }
    }

    const alternateSlot = { startsAt: '2035-05-02T09:00:00Z', endsAt: '2035-05-02T10:00:00Z' };
    const samePatient = await Promise.all([staff, otherStaff].map(({ id }) => request(appointments, {
      method: 'POST', cookie: first.cookie, body: appointmentRequest(id, alternateSlot),
    })));
    expect(samePatient.map(({ response }) => response.status).sort()).toEqual([201, 409]);
    for (const result of samePatient) {
      if (result.response.status === 409) {
        await error(result, 409, 'APPOINTMENT_OVERLAP');
      }
    }

    const booked = await json<Appointment>(await request(appointments, {
      method: 'POST', cookie: second.cookie, body: appointmentRequest(staff.id, secondSlot),
    }), 201);
    const path = `${appointments}/${booked.id}`;
    await error(await request(`${path}/reschedule`, {
      method: 'POST', cookie: staff.cookie, body: firstSlot,
    }), 409, 'APPOINTMENT_OVERLAP');
    expect(await json(await request(path, { cookie: second.cookie }), 200)).toEqual(booked);
  }, 20_000);

  it('controla el acceso clínico por asignación vigente, conserva versiones y audita las operaciones', async () => {
    const { db } = testDatabase();
    const { request, adminSession, adminProfile, patient, clinician, assign } = await adminFixture(db);
    const first = await patient('paciente-expediente');
    const assigned = await clinician('clinico-asignado');
    const unassigned = await clinician('clinico-no-asignado');
    const assignment = await assign(first, assigned);
    const note = `seguimiento ficticio ${randomUUID()}`;
    const fields = {
      patientId: first.id, sessionCount: 1, consultationReason: 'Consulta de ejemplo',
      triggers: 'Situación de ejemplo', orientationPlan: 'Plan de ejemplo', followUp: note,
    };

    await error(await request(records), 401);
    await error(await request(records, {
      method: 'POST', cookie: unassigned.cookie, body: fields,
    }), 403, 'ASSIGNMENT_REQUIRED');
    const created = await json<ClinicalRecord>(await request(records, {
      method: 'POST', cookie: assigned.cookie, body: fields,
    }), 201);
    expect(created).toMatchObject({ ...fields, version: 1, archivedAt: null });
    const path = `${records}/${created.id}`;

    for (const actor of [first, adminSession]) {
      await error(await request(records, { cookie: actor.cookie }), 403);
      await error(await request(path, { cookie: actor.cookie }), 403);
      await error(await request(path, {
        method: 'PATCH', cookie: actor.cookie, body: { version: 1, followUp: 'Edición rechazada' },
      }), 403);
    }
    expect(await json(await request(records, { cookie: unassigned.cookie }), 200)).toMatchObject({ items: [] });
    await error(await request(`${records}?patientId=${first.id}`, { cookie: unassigned.cookie }), 403);
    await error(await request(path, { cookie: unassigned.cookie }), 404, 'RECORD_NOT_FOUND');
    await error(await request(`${path}/archive`, {
      method: 'POST', cookie: unassigned.cookie, body: { version: 1 },
    }), 404, 'RECORD_NOT_FOUND');
    const filtered = await json<{ items: ClinicalRecord[] }>(await request(`${records}?patientId=${first.id}`, {
      cookie: assigned.cookie,
    }), 200);
    expect(filtered.items.map(({ id }) => id)).toEqual([created.id]);
    expect(await json(await request(path, { cookie: assigned.cookie }), 200)).toEqual(created);

    const concurrent = await Promise.all(['Cambio ficticio A', 'Cambio ficticio B'].map((followUp) => request(path, {
      method: 'PATCH', cookie: assigned.cookie, body: { version: 1, followUp },
    })));
    expect(concurrent.map(({ response }) => response.status).sort()).toEqual([200, 409]);
    const edited = concurrent.find(({ response }) => response.status === 200);
    const rejected = concurrent.find(({ response }) => response.status === 409);
    if (!edited || !rejected) {
      throw new Error('Se esperaba exactamente una edición y un conflicto de versión.');
    }
    const revision = await json<ClinicalRecord>(edited, 200);
    expect(revision).toMatchObject({ version: 2, id: created.id });
    expect(['Cambio ficticio A', 'Cambio ficticio B']).toContain(revision.followUp);
    await error(rejected, 409, 'RECORD_CONFLICT');
    expect(await json(await request(path, { cookie: assigned.cookie }), 200)).toEqual(revision);

    const archived = await json<ClinicalRecord>(await request(`${path}/archive`, {
      method: 'POST', cookie: assigned.cookie, body: { version: 2 },
    }), 200);
    expect(archived).toMatchObject({ id: created.id, version: 3, archivedAt: expect.any(String) });
    expect(await json(await request(records, { cookie: assigned.cookie }), 200)).toMatchObject({ items: [] });
    expect(await json(await request(`${records}?includeArchived=true`, { cookie: assigned.cookie }), 200))
      .toMatchObject({ items: [archived] });
    expect(await json(await request(path, { cookie: assigned.cookie }), 200)).toEqual(archived);

    await json(await request(`${admin}/assignments/${assignment.id}/revoke`, {
      method: 'POST', cookie: adminSession.cookie,
    }), 200);
    await error(await request(path, { cookie: assigned.cookie }), 404, 'RECORD_NOT_FOUND');
    await error(await request(path, {
      method: 'PATCH', cookie: assigned.cookie, body: { version: 3, followUp: 'Edición tras revocación' },
    }), 404, 'RECORD_NOT_FOUND');
    expect(await json(await request(`${records}?includeArchived=true`, { cookie: assigned.cookie }), 200))
      .toMatchObject({ items: [] });

    const history = await db.select().from(recordHistory)
      .where(eq(recordHistory.recordId, created.id)).orderBy(recordHistory.version);
    expect(history.map(({ version, snapshot }) => [version, snapshot.followUp])).toEqual([
      [1, note], [2, revision.followUp], [3, revision.followUp],
    ]);
    const events = await db.select().from(auditEvents).where(eq(auditEvents.resourceId, created.id));
    const access = events.map(({ actorId, action, outcome }) => [actorId, action, outcome]);
    expect(access).toEqual(expect.arrayContaining([
      [assigned.id, 'record.create', 'allowed'],
      [assigned.id, 'record.list', 'allowed'],
      [assigned.id, 'record.read', 'allowed'],
      [assigned.id, 'record.update', 'allowed'],
      [assigned.id, 'record.archive', 'allowed'],
      [assigned.id, 'record.read', 'denied'],
      [unassigned.id, 'record.read', 'denied'],
      [adminProfile.id, 'record.read', 'denied'],
      [first.id, 'record.read', 'denied'],
    ]));
    expect(access.filter((entry) => entry.join(':') === `${assigned.id}:record.update:allowed`)).toHaveLength(1);
    for (const event of events) {
      expect(event.createdAt).toBeInstanceOf(Date);
      expect(event.resourceType).toBe('record');
    }
    expect(JSON.stringify(events)).not.toContain(note);
    expect(JSON.stringify(events)).not.toContain(revision.followUp);
  }, 20_000);

  it('rechaza sesiones expiradas y revocadas y entrega la recuperación por el canal local', async () => {
    const { db } = testDatabase();
    const { request, signIn, adminSession, invitePatient, resetLinks } = await adminFixture(db);
    const account = credentials('recuperacion');
    const controlNumber = randomUUID();
    const invitation = await invitePatient({ email: account.email, controlNumber });
    await json(await request(`${base}/patients/register`, {
      method: 'POST', body: { ...account, controlNumber, invitationToken: invitation.token },
    }), 201);
    const expired = await signIn(account);
    const active = await signIn(account);
    const revoked = await signIn(account);
    await json(await request(me, { cookie: expired.cookie }), 200);
    type Session = Id & { createdAt: string; expiresAt: string };
    async function getSession(cookie: string) {
      const body = await json<{ session: Session }>(await request(`${base}/auth/get-session`, { cookie }), 200);
      expect(body.session).toEqual({
        id: expect.any(String), createdAt: expect.any(String), expiresAt: expect.any(String),
      });
      return body.session;
    }
    const expiredSession = await getSession(expired.cookie);
    const activeSession = await getSession(active.cookie);
    const revokedSession = await getSession(revoked.cookie);
    const otherSession = await getSession(adminSession.cookie);
    await db.update(session).set({ expiresAt: new Date(0) }).where(eq(session.id, expiredSession.id));
    await error(await request(me, { cookie: expired.cookie }), 401);
    const visible = await json<Session[]>(await request(`${me}/sessions`, { cookie: active.cookie }), 200);
    expect(visible).toHaveLength(2);
    expect(visible).toEqual(expect.arrayContaining([activeSession, revokedSession]));
    await error(await request(`${me}/sessions/${otherSession.id}`, {
      method: 'DELETE', cookie: active.cookie,
    }), 404);
    await json(await request(`${me}/sessions/${revokedSession.id}`, {
      method: 'DELETE', cookie: active.cookie,
    }), 200);
    await error(await request(me, { cookie: revoked.cookie }), 401);
    await json(await request(me, { cookie: active.cookie }), 200);
    expect(await json(await request(`${me}/sessions`, { cookie: active.cookie }), 200)).toEqual([activeSession]);

    await json(await request(`${base}/auth/request-password-reset`, {
      method: 'POST', body: { email: account.email },
    }), 200);
    await expect.poll(() => resetLinks.length).toBe(1);
    const token = resetLinks[0]?.pathname.split('/').at(-1);
    expect(token).toBeTruthy();
    const newPassword = credentials('nueva').password;
    await json(await request(`${base}/auth/reset-password`, {
      method: 'POST', body: { token, newPassword },
    }), 200);
    await error(await request(me, { cookie: active.cookie }), 401);
    const signedIn = await signIn({ ...account, password: newPassword });
    await json(await request(me, { cookie: signedIn.cookie }), 200);
    await json(await request(`${base}/auth/sign-out`, { method: 'POST', cookie: signedIn.cookie }), 200);
    await error(await request(me, { cookie: signedIn.cookie }), 401);
  }, 20_000);

  it('mantiene la comprobación de vida y devuelve 503 cuando PostgreSQL no admite la conexión', async () => {
    const database = testDatabase();
    const healthy = createHttpFixture(database.db);
    expect(await json(await healthy.request(`${base}/health/ready`), 200)).toEqual({ status: 'ok' });
    const unavailable = new URL(database.url);
    unavailable.pathname = `/psicologia_absent_${randomUUID().replaceAll('-', '')}`;
    const failing = createDatabase(unavailable.toString());
    try {
      const { request } = createHttpFixture(failing.db);
      expect(await json(await request(`${base}/health/live`), 200)).toEqual({ status: 'ok' });
      const body = await error(await request(`${base}/health/ready`), 503, 'SERVICE_UNAVAILABLE');
      expect(JSON.stringify(body)).not.toContain(unavailable.pathname.slice(1));
    } finally {
      await failing.pool.end();
    }
  });
});
