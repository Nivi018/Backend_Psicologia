import { and, asc, eq, gt, isNull, lt, sql, type SQL } from 'drizzle-orm';
import type { Database } from '../../db/index.js';
import { appointments, assignments, profiles } from '../../db/schema.js';
import { HttpError } from '../../http/errors.js';
import type { Actor } from '../identity/actor.js';
import { lockPatient } from '../identity/patient-lock.js';

export type Appointment = typeof appointments.$inferSelect;

type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0];
type TimeSlot = Pick<Appointment, 'startsAt' | 'endsAt'>;
type AppointmentDetails = Pick<Appointment, 'title' | 'sessionNumber'>;
type AppointmentRequest = Pick<Appointment, 'clinicianId' | 'title' | 'startsAt'>;
type ListOptions = {
  limit: number;
  offset: number;
  status?: Appointment['status'];
  patientId?: Appointment['patientId'];
  clinicianId?: Appointment['clinicianId'];
  rangeStart?: Date;
  rangeEnd?: Date;
};
type AppointmentAction =
  | { type: 'confirm' }
  | { type: 'reschedule'; slot: TimeSlot }
  | { type: 'edit'; details: { [Field in keyof AppointmentDetails]?: AppointmentDetails[Field] | undefined } }
  | { type: 'cancel' };

function agendaScope(actor: Actor): SQL {
  switch (actor.role) {
    case 'patient':
      return eq(appointments.patientId, actor.id);
    case 'clinician':
      return eq(appointments.clinicianId, actor.id);
    default:
      throw new HttpError(403, 'No tienes acceso a la agenda', 'FORBIDDEN');
  }
}

function appointmentNotFound() {
  return new HttpError(404, 'No se encontró la cita', 'APPOINTMENT_NOT_FOUND');
}

async function lockActiveAssignment(tx: Transaction, patientId: string, clinicianId: string) {
  // La revocación bloquea la misma asignación antes de modificar sus citas.
  const [assignment] = await tx.select({ id: assignments.id }).from(assignments)
    .where(and(
      eq(assignments.patientId, patientId),
      eq(assignments.clinicianId, clinicianId),
      isNull(assignments.revokedAt),
    ))
    .limit(1)
    .for('share');
  if (!assignment) {
    throw new HttpError(403, 'No hay una asignación vigente entre el paciente y el profesional', 'ASSIGNMENT_REQUIRED');
  }
}

function postgresErrorCode(error: unknown): string | undefined {
  // Drizzle may wrap the PostgreSQL error in a query error.
  for (let cause = error; cause instanceof Error; cause = cause.cause) {
    if ('code' in cause && typeof cause.code === 'string') {
      return cause.code;
    }
  }
}

async function writeAppointment(db: Database, write: (tx: Transaction) => Promise<Appointment>) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await db.transaction(write);
    } catch (error) {
      const code = postgresErrorCode(error);
      if (code === '23P01') {
        throw new HttpError(409, 'El horario se solapa con otra cita activa', 'APPOINTMENT_OVERLAP');
      }
      if (code !== '40P01' && code !== '40001') {
        throw error;
      }
      if (attempt > 0) {
        throw new HttpError(409, 'Hubo un cambio concurrente en la agenda; vuelve a intentarlo', 'APPOINTMENT_CONFLICT');
      }
      // Tras el rollback, un reintento permite detectar la reserva concurrente.
    }
  }
}

export async function listAppointments(
  db: Database, actor: Actor, { limit, offset, status, patientId, clinicianId, rangeStart, rangeEnd }: ListOptions,
) {
  const rows = await db.select().from(appointments)
    .where(and(
      agendaScope(actor),
      status === undefined ? undefined : eq(appointments.status, status),
      patientId === undefined ? undefined : eq(appointments.patientId, patientId),
      clinicianId === undefined ? undefined : eq(appointments.clinicianId, clinicianId),
      rangeStart === undefined ? undefined : gt(appointments.endsAt, rangeStart),
      rangeEnd === undefined ? undefined : lt(appointments.startsAt, rangeEnd),
    ))
    .orderBy(asc(appointments.startsAt), asc(appointments.id))
    .limit(limit + 1)
    .offset(offset);

  return {
    items: rows.slice(0, limit),
    limit,
    offset,
    hasMore: rows.length > limit,
  };
}

export async function getAppointment(db: Database, actor: Actor, id: string) {
  const [appointment] = await db.select().from(appointments)
    .where(and(agendaScope(actor), eq(appointments.id, id)));
  if (!appointment) {
    throw appointmentNotFound();
  }
  return appointment;
}

export async function requestAppointment(db: Database, actor: Actor, input: AppointmentRequest) {
  if (actor.role !== 'patient') {
    throw new HttpError(403, 'Solo un paciente puede solicitar sus citas', 'FORBIDDEN');
  }

  return writeAppointment(db, async (tx) => {
    await lockActiveAssignment(tx, actor.id, input.clinicianId);

    if (input.startsAt.getTime() <= Date.now()) {
      throw new HttpError(422, 'El inicio de la cita debe estar en el futuro', 'APPOINTMENT_START_NOT_FUTURE');
    }
    const endsAt = new Date(input.startsAt.getTime() + 60 * 60 * 1000);
    if (endsAt.getUTCFullYear() > 9999) {
      throw new HttpError(422, 'El fin de la cita está fuera del rango permitido', 'INVALID_APPOINTMENT_END');
    }
    const [appointment] = await tx.insert(appointments).values({
      ...input,
      endsAt,
      patientId: actor.id,
      status: 'requested',
    }).returning();
    if (!appointment) {
      throw new Error('Appointment insert did not return a row');
    }
    return appointment;
  });
}

async function issueSessionNumber(tx: Transaction, patientId: string) {
  const [patient] = await tx.update(profiles).set({
    lastAppointmentSessionNumber: sql`${profiles.lastAppointmentSessionNumber} + 1`,
  }).where(and(eq(profiles.id, patientId), lt(profiles.lastAppointmentSessionNumber, 2_147_483_647)))
    .returning({ number: profiles.lastAppointmentSessionNumber });
  if (!patient) {
    throw new HttpError(409, 'No se puede emitir otro número de sesión para este paciente', 'SESSION_NUMBER_EXHAUSTED');
  }
  return patient.number;
}

export async function manageAppointment(db: Database, actor: Actor, id: string, action: AppointmentAction) {
  if (actor.role !== 'clinician') {
    throw new HttpError(403, 'Solo un profesional puede gestionar sus citas', 'FORBIDDEN');
  }

  return writeAppointment(db, async (tx) => {
    const scope = and(eq(appointments.clinicianId, actor.id), eq(appointments.id, id));
    // Los participantes son inmutables; esta lectura no bloquea la cita.
    const [participants] = await tx.select({ patientId: appointments.patientId }).from(appointments).where(scope);
    if (!participants) {
      throw appointmentNotFound();
    }
    // Keep patient -> assignment -> appointment lock order, including when revocation races.
    if (action.type === 'confirm' && !await lockPatient(tx, participants.patientId)) {
      throw appointmentNotFound();
    }
    await lockActiveAssignment(tx, participants.patientId, actor.id);

    const [current] = await tx.select().from(appointments).where(scope).for('update');
    if (!current) {
      throw appointmentNotFound();
    }
    if (current.status === 'cancelled' || (action.type === 'confirm' && current.status !== 'requested')) {
      throw new HttpError(409, 'La operación no es válida para el estado actual de la cita', 'INVALID_APPOINTMENT_STATE');
    }

    let changes;
    switch (action.type) {
      case 'edit': {
        const { title, sessionNumber } = action.details;
        if (sessionNumber !== undefined && sessionNumber !== current.sessionNumber) {
          throw new HttpError(409, 'El número de sesión no se puede editar', 'SESSION_NUMBER_IMMUTABLE');
        }
        if (title === undefined) return current;
        changes = { title };
        break;
      }
      case 'reschedule': changes = action.slot; break;
      case 'confirm': {
        const sessionNumber = current.sessionNumber ?? await issueSessionNumber(tx, current.patientId);
        changes = { status: 'confirmed' as const, sessionNumber };
        break;
      }
      case 'cancel': changes = { status: 'cancelled' as const }; break;
    }
    const [appointment] = await tx.update(appointments)
      .set({ ...changes, updatedAt: sql`clock_timestamp()` }).where(scope).returning();
    if (!appointment) {
      throw appointmentNotFound();
    }
    return appointment;
  });
}
