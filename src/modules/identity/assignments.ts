import { and, eq, gt, inArray, isNull, sql } from "drizzle-orm";
import type { Database } from "../../db/index.js";
import { appointments, assignments, auditEvents, profiles } from "../../db/schema.js";
import { HttpError } from "../../http/errors.js";
import { openInitialRecord } from "../records/records.js";
import { lockPatient } from "./patient-lock.js";

export async function assignPatient(
  db: Database,
  actorId: string,
  { patientId, clinicianId }: { patientId: string; clinicianId: string },
) {
  return db.transaction(async (tx) => {
    if (!await lockPatient(tx, patientId)) {
      throw new HttpError(404, "Paciente o profesional no encontrado.");
    }
    const [clinician] = await tx.select({ id: profiles.id })
      .from(profiles)
      .where(and(eq(profiles.id, clinicianId), eq(profiles.role, "clinician")))
      .for("share");

    if (!clinician) {
      throw new HttpError(404, "Paciente o profesional no encontrado.");
    }

    const [assignment] = await tx.insert(assignments).values({ patientId, clinicianId, assignedBy: actorId })
      .onConflictDoNothing().returning();
    if (!assignment) {
      throw new HttpError(409, "La asignación ya está vigente.", "ASSIGNMENT_ALREADY_ACTIVE");
    }

    await tx.insert(auditEvents).values({
      actorId,
      action: "assign",
      resourceType: "assignment",
      resourceId: assignment.id,
      outcome: "allowed",
    });
    await openInitialRecord(tx, actorId, patientId, assignment.id);
    return assignment;
  }, { isolationLevel: "read committed" });
}

export async function revokeAssignment(db: Database, actorId: string, id: string) {
  return db.transaction(async (tx) => {
    // Agenda locks the assignment before any appointment write. Revocation
    // takes the same lock first, then cancels the appointments that outlive it.
    const [assignment] = await tx.update(assignments)
      .set({ revokedAt: sql`greatest(clock_timestamp(), ${assignments.assignedAt})`, revokedBy: actorId })
      .where(and(eq(assignments.id, id), isNull(assignments.revokedAt)))
      .returning();
    if (!assignment) {
      throw new HttpError(404, "No se encontró una asignación vigente.");
    }

    const revokedAt = tx.select({ revokedAt: assignments.revokedAt }).from(assignments)
      .where(eq(assignments.id, id)).getSQL();
    const cancelledAppointments = tx.update(appointments)
      .set({ status: "cancelled", updatedAt: sql`(${revokedAt})` })
      .where(and(
        eq(appointments.patientId, assignment.patientId),
        eq(appointments.clinicianId, assignment.clinicianId),
        inArray(appointments.status, ["requested", "confirmed"]),
        gt(appointments.endsAt, sql`(${revokedAt})`),
      ))
      .returning({ id: appointments.id }).getSQL();

    await tx.execute(sql`
      with cancelled as (${cancelledAppointments})
      insert into ${auditEvents} (actor_id, action, resource_type, resource_id, outcome)
      select ${actorId}, 'cancel_on_assignment_revocation', 'appointment', id::text, 'allowed'
      from cancelled
    `);
    await tx.insert(auditEvents).values({
      actorId,
      action: "revoke",
      resourceType: "assignment",
      resourceId: assignment.id,
      outcome: "allowed",
    });
    return assignment;
  });
}

export function serializeAssignment(assignment: typeof assignments.$inferSelect) {
  return {
    ...assignment,
    assignedAt: assignment.assignedAt.toISOString(),
    revokedAt: assignment.revokedAt?.toISOString() ?? null,
  };
}
