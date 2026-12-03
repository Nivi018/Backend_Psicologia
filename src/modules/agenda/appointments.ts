import { and, asc, eq, isNull, sql, type SQL } from 'drizzle-orm';
import type { Database } from '../../db/index.js';
import { appointments, assignments } from '../../db/schema.js';
import { HttpError } from '../../http/errors.js';
import type { Actor } from '../identity/actor.js';

export type Appointment = typeof appointments.$inferSelect;

type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0];
type TimeSlot = Pick<Appointment, 'startsAt' | 'endsAt'>;
type AppointmentDetails = Pick<Appointment, 'title' | 'sessionNumber'>;
type AppointmentRequest = Pick<Appointment, 'clinicianId'> & AppointmentDetails & TimeSlot;
type ListOptions = {
  limit: number;
  offset: number;
  status?: Appointment['status'];
  patientId?: Appointment['patientId'];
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

export async function listAppointments(db: Database, actor: Actor, { limit, offset, status, patientId }: ListOptions) {
  const rows = await db.select().from(appointments)
    .where(and(
      agendaScope(actor),
      status === undefined ? undefined : eq(appointments.status, status),
      patientId === undefined ? undefined : eq(appointments.patientId, patientId),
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

    const [appointment] = await tx.insert(appointments).values({
      ...input,
      patientId: actor.id,
      status: 'requested',
    }).returning();
    if (!appointment) {
      throw new Error('Appointment insert did not return a row');
    }
    return appointment;
  });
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
      case 'edit': changes = action.details; break;
      case 'reschedule': changes = action.slot; break;
      case 'confirm': changes = { status: 'confirmed' as const }; break;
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
