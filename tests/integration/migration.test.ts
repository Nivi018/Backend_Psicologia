import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { describe, expect, it } from 'vitest';
import { appointments, auditEvents, profiles, recordHistory, records } from '../../src/db/schema.js';
import { manageAppointment } from '../../src/modules/agenda/appointments.js';
import { createTestDatabase, migrationsFolder } from './postgres.js';

const testDatabaseUrl = process.env.TEST_DATABASE_URL;

async function createPreviousSchema(folder: string) {
  const journalPath = join('meta', '_journal.json');
  const journal = JSON.parse(await readFile(join(migrationsFolder, journalPath), 'utf8')) as {
    entries: { idx: number; tag: string }[];
  };
  journal.entries = journal.entries.filter(({ idx }) => idx <= 2);
  await mkdir(join(folder, 'meta'));
  await writeFile(join(folder, journalPath), JSON.stringify(journal));
  await Promise.all(journal.entries.map(async ({ tag }) => {
    const filename = `${tag}.sql`;
    await copyFile(join(migrationsFolder, filename), join(folder, filename));
  }));
  return createTestDatabase(testDatabaseUrl, folder);
}

describe.skipIf(testDatabaseUrl === undefined)('migración de expedientes y citas existentes', () => {
  it('regulariza una única vez y conserva expedientes, cuentas y números preexistentes', async () => {
    const folder = await mkdtemp(join(tmpdir(), 'psicologia-migrations-'));
    let database: Awaited<ReturnType<typeof createTestDatabase>> | undefined;
    try {
      database = await createPreviousSchema(folder);
      const { db, pool } = database;
      const users = [
        ['admin', 'admin'], ['clinician', 'clinician'], ['second-clinician', 'clinician'],
        ['missing', 'patient'], ['manual', 'patient'], ['archived', 'patient'],
        ['unassigned', 'patient'], ['revoked', 'patient'],
      ];
      for (const [id, role] of users) {
        await pool.query('INSERT INTO "user" (id, name, email) VALUES ($1, $1, $2)', [id, `${id}@test.example`]);
        await pool.query("INSERT INTO profiles (id, role, given_name, family_name) VALUES ($1, $2, $1, 'Prueba')", [id, role]);
      }
      const assignment = await pool.query<{ id: string }>(`
        INSERT INTO assignments (patient_id, clinician_id, assigned_by, assigned_at)
        VALUES ('missing', 'clinician', 'admin', '2020-01-01T00:00:00Z'),
          ('missing', 'second-clinician', 'admin', '2020-01-02T00:00:00Z'),
          ('manual', 'clinician', 'admin', '2020-01-01T00:00:00Z'),
          ('archived', 'clinician', 'admin', '2020-01-01T00:00:00Z')
        RETURNING id
      `);
      await pool.query(`
        INSERT INTO assignments (patient_id, clinician_id, assigned_by, revoked_at, revoked_by)
        VALUES ('revoked', 'clinician', 'admin', now(), 'admin')
      `);
      await pool.query(`
        INSERT INTO records (patient_id, follow_up, archived_at)
        VALUES ('manual', 'Seguimiento manual', NULL), ('archived', 'Archivado', '2021-01-01T00:00:00Z')
      `);
      await pool.query(`
        INSERT INTO appointments (patient_id, clinician_id, title, session_number, starts_at, ends_at, status)
        VALUES ('missing', 'clinician', 'Cancelada previa', 9, '2022-01-01T09:00:00Z', '2022-01-01T10:00:00Z', 'cancelled'),
          ('missing', 'clinician', 'Solicitud previa', 4, '2022-01-01T10:00:00Z', '2022-01-01T11:00:00Z', 'requested')
      `);

      await migrate(db, { migrationsFolder });
      await migrate(db, { migrationsFolder });

      const all = await db.select().from(records);
      expect(all.map(({ patientId }) => patientId).sort()).toEqual(['archived', 'manual', 'missing']);
      expect(all).toContainEqual(expect.objectContaining({ patientId: 'manual', followUp: 'Seguimiento manual' }));
      expect(all).toContainEqual(expect.objectContaining({ patientId: 'archived', archivedAt: new Date('2021-01-01T00:00:00Z') }));
      const initial = all.find(({ patientId }) => patientId === 'missing');
      expect(initial).toMatchObject({ version: 1, sessionCount: 0, followUp: null, archivedAt: null });
      const sourceAssignmentId = assignment.rows[0]?.id;
      expect(await db.select().from(recordHistory)).toEqual([expect.objectContaining({
        recordId: initial?.id, actorId: null, sourceAssignmentId,
        snapshot: expect.objectContaining({ id: initial?.id, patientId: 'missing', version: 1 }),
      })]);
      expect(await db.select().from(auditEvents)).toEqual([expect.objectContaining({
        resourceId: initial?.id, actorId: null, sourceAssignmentId, action: 'record.initial_backfill',
      })]);
      const patientProfiles = await db.select().from(profiles);
      expect(patientProfiles).toHaveLength(users.length);
      expect(patientProfiles).toContainEqual(expect.objectContaining({ id: 'missing', lastAppointmentSessionNumber: 9 }));
      const old = await db.select().from(appointments);
      expect(old.map(({ sessionNumber }) => sessionNumber).sort()).toEqual([4, 9]);
      const pending = old.find(({ status }) => status === 'requested');
      if (!pending) throw new Error('Falta la cita legada solicitada.');
      const actor = { id: 'clinician', role: 'clinician' } as const;
      expect(await manageAppointment(db, actor, pending.id, { type: 'confirm' }))
        .toMatchObject({ status: 'confirmed', sessionNumber: 4 });
      const [next] = await db.insert(appointments).values({
        patientId: 'missing', clinicianId: 'clinician', title: 'Sin número',
        startsAt: new Date('2022-01-01T11:00:00Z'), endsAt: new Date('2022-01-01T12:00:00Z'),
      }).returning();
      if (!next) throw new Error('No se insertó la cita sin número.');
      expect(await manageAppointment(db, actor, next.id, { type: 'confirm' }))
        .toMatchObject({ status: 'confirmed', sessionNumber: 10 });
    } finally {
      try {
        await database?.close();
      } finally {
        await rm(folder, { recursive: true, force: true });
      }
    }
  }, 30_000);
});
