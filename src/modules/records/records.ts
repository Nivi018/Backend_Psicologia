import { and, asc, eq, gt, isNull, sql } from 'drizzle-orm';
import type { Database } from '../../db/index.js';
import { assignments, recordHistory, records } from '../../db/schema.js';
import { HttpError } from '../../http/errors.js';
import { auditRecordAccess, type RecordAction } from '../audit/record-events.js';
import type { Actor } from '../identity/actor.js';
import { lockPatient } from '../identity/patient-lock.js';

type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0];
type ClinicalRecord = typeof records.$inferSelect;
type ClinicalFields = Pick<
  ClinicalRecord,
  'sessionCount' | 'consultationReason' | 'triggers' | 'orientationPlan' | 'followUp'
>;
type NewRecord = ClinicalFields & Pick<ClinicalRecord, 'patientId'>;
type RecordChanges = Partial<{ [Field in keyof ClinicalFields]: ClinicalFields[Field] | undefined }>;
type ListOptions = { patientId?: string | undefined; cursor?: string | undefined; limit: number; includeArchived: boolean };
type AccessResult<T> = { value: T; resourceIds: readonly (string | null)[] } | HttpError;

export function recordJson(record: ClinicalRecord) {
  return {
    ...record,
    archivedAt: record.archivedAt?.toISOString() ?? null,
    createdAt: record.createdAt.toISOString(),
    updatedAt: record.updatedAt.toISOString(),
  };
}

function recordNotFound() {
  return new HttpError(404, 'No se encontró el expediente', 'RECORD_NOT_FOUND');
}

function assignmentRequired() {
  return new HttpError(403, 'No tienes una asignación clínica vigente para ese paciente', 'ASSIGNMENT_REQUIRED');
}

async function withRecordAccess<T>(
  db: Database,
  actor: Actor,
  action: RecordAction,
  recordId: string | null,
  operation: (tx: Transaction) => Promise<AccessResult<T>>,
): Promise<T> {
  const result = await db.transaction(async (tx) => {
    const access = actor.role === 'clinician'
      ? await operation(tx)
      : new HttpError(403, 'No tienes acceso a los expedientes', 'FORBIDDEN');
    if (access instanceof HttpError) {
      await auditRecordAccess(tx, actor.id, action, [recordId], 'denied');
    } else {
      await auditRecordAccess(tx, actor.id, action, access.resourceIds, 'allowed');
    }
    return access;
  }, { isolationLevel: 'read committed' });

  // Return denials from the transaction so their audit event commits before the HTTP error.
  if (result instanceof HttpError) {
    throw result;
  }
  return result.value;
}

function activeAssignment(clinicianId: string) {
  return and(eq(assignments.clinicianId, clinicianId), isNull(assignments.revokedAt));
}

async function hasAssignment(tx: Transaction, clinicianId: string, patientId: string) {
  // FOR SHARE conflicts with the row update used to revoke the assignment.
  const [assignment] = await tx.select({ id: assignments.id }).from(assignments)
    .where(and(activeAssignment(clinicianId), eq(assignments.patientId, patientId)))
    .limit(1)
    .for('share');
  return assignment !== undefined;
}

async function saveHistory(tx: Transaction, actorId: string, record: ClinicalRecord, sourceAssignmentId?: string) {
  await tx.insert(recordHistory).values({
    actorId,
    recordId: record.id,
    version: record.version,
    snapshot: recordJson(record),
    sourceAssignmentId,
  });
}

async function insertRecord(tx: Transaction, input: Pick<NewRecord, 'patientId'> & Partial<ClinicalFields>) {
  const [record] = await tx.insert(records).values(input).returning();
  if (!record) {
    throw new Error('Record insert did not return a row');
  }
  return record;
}

// Called with the patient profile already locked, in the assignment transaction.
export async function openInitialRecord(tx: Transaction, actorId: string, patientId: string, assignmentId: string) {
  const [existing] = await tx.select({ id: records.id }).from(records)
    .where(eq(records.patientId, patientId)).limit(1);
  if (existing) return;

  const record = await insertRecord(tx, { patientId });
  await saveHistory(tx, actorId, record, assignmentId);
  await auditRecordAccess(tx, actorId, 'record.initial_open', [record.id], 'allowed', assignmentId);
}

export function createRecord(db: Database, actor: Actor, input: NewRecord) {
  return withRecordAccess(db, actor, 'record.create', null, async (tx) => {
    if (!await lockPatient(tx, input.patientId) || !await hasAssignment(tx, actor.id, input.patientId)) {
      return assignmentRequired();
    }

    const record = await insertRecord(tx, input);
    await saveHistory(tx, actor.id, record);
    return { value: record, resourceIds: [record.id] };
  });
}

export function listRecords(db: Database, actor: Actor, options: ListOptions) {
  const { limit, cursor, patientId, includeArchived } = options;
  return withRecordAccess(db, actor, 'record.list', null, async (tx) => {
    if (patientId !== undefined && !await hasAssignment(tx, actor.id, patientId)) {
      return assignmentRequired();
    }

    const rows = await tx.select({ record: records }).from(records)
      .innerJoin(assignments, eq(assignments.patientId, records.patientId))
      .where(and(
        activeAssignment(actor.id),
        patientId === undefined ? undefined : eq(records.patientId, patientId),
        cursor === undefined ? undefined : gt(records.id, cursor),
        includeArchived ? undefined : isNull(records.archivedAt),
      ))
      .orderBy(asc(records.id))
      .limit(limit + 1)
      .for('share', { of: assignments });

    const items = rows.slice(0, limit).map(({ record }) => record);
    return {
      value: { items, limit, nextCursor: rows.length > limit ? items.at(-1)?.id ?? null : null },
      resourceIds: items.length ? items.map(({ id }) => id) : [null],
    };
  });
}

export function getRecord(db: Database, actor: Actor, id: string) {
  return withRecordAccess(db, actor, 'record.read', id, async (tx) => {
    const [row] = await tx.select({ record: records }).from(records)
      .innerJoin(assignments, eq(assignments.patientId, records.patientId))
      .where(and(activeAssignment(actor.id), eq(records.id, id)))
      .for('share', { of: assignments });
    if (!row) {
      return recordNotFound();
    }
    return { value: row.record, resourceIds: [row.record.id] };
  });
}

export function changeRecord(
  db: Database,
  actor: Actor,
  id: string,
  version: number,
  change: { type: 'update'; fields: RecordChanges } | { type: 'archive' },
) {
  const action = change.type === 'update' ? 'record.update' : 'record.archive';
  return withRecordAccess(db, actor, action, id, async (tx) => {
    const [scope] = await tx.select({ patientId: records.patientId }).from(records).where(eq(records.id, id));
    if (!scope || !await hasAssignment(tx, actor.id, scope.patientId)) {
      return recordNotFound();
    }

    const updatedAt = new Date();
    const fields = change.type === 'update' ? change.fields : { archivedAt: updatedAt };
    const [record] = await tx.update(records).set({
      ...fields,
      updatedAt,
      version: sql`${records.version} + 1`,
    }).where(and(
      eq(records.id, id),
      eq(records.patientId, scope.patientId),
      eq(records.version, version),
      isNull(records.archivedAt),
    )).returning();
    if (!record) {
      throw new HttpError(409, 'El expediente cambió de versión o está archivado', 'RECORD_CONFLICT');
    }

    await saveHistory(tx, actor.id, record);
    return { value: record, resourceIds: [record.id] };
  });
}
