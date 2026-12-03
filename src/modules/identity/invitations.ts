import { createHash, randomBytes } from "node:crypto";
import { z } from "@hono/zod-openapi";
import { and, eq, gt, isNull, sql } from "drizzle-orm";
import type { Database } from "../../db/index.js";
import { auditEvents, patientInvitations, staffInvitations } from "../../db/schema.js";
import { HttpError } from "../../http/errors.js";
import {
  AccountConflict, credentials, hashPassword, insertCredentialAccount, type AccountInput, type IdentityTransaction,
} from "./accounts.js";

const controlNumber = z.string().trim().min(1).max(100);
const invitationTokenSchema = z.string().max(128).optional().openapi({ description: "Token requerido de la invitación." });
const expiresIn24Hours = sql`now() + interval '24 hours'`;

export const invitationInput = z.strictObject({ email: credentials.shape.email, controlNumber });
const patientDetails = z.object({
  controlNumber,
  phone: z.string().trim().min(1).max(50).optional(),
  sex: z.string().trim().min(1).max(100).optional(),
  age: z.number().int().nonnegative().max(150).optional(),
  maritalStatus: z.string().trim().min(1).max(100).optional(),
  address: z.string().trim().min(1).max(500).optional(),
  program: z.string().trim().min(1).max(200).optional(),
  modality: z.string().trim().min(1).max(100).optional(),
  semester: z.number().int().nonnegative().max(100).optional(),
});
export const registrationInput = credentials.extend({ ...patientDetails.shape, invitationToken: invitationTokenSchema });
export const staffInvitationInput = z.strictObject({ email: credentials.shape.email });
export const staffRegistrationInput = credentials.extend({ invitationToken: invitationTokenSchema });
export type DeliverStaffInvitation = (value: { email: string; token: string }) => Promise<void>;

function hashToken(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

async function auditInvitation(
  tx: IdentityTransaction,
  actorId: string,
  resourceId: string,
  action: "issue" | "redeem",
  resourceType: "patient_invitation" | "staff_invitation",
) {
  await tx.insert(auditEvents).values({ actorId, action, resourceType, resourceId, outcome: "allowed" });
}

export async function issuePatientInvitation(
  db: Database,
  actorId: string,
  input: z.infer<typeof invitationInput>,
) {
  const token = randomBytes(32).toString("base64url");
  const invitation = await db.transaction(async (tx) => {
    const [created] = await tx.insert(patientInvitations).values({
      ...input,
      tokenHash: hashToken(token),
      createdBy: actorId,
      expiresAt: expiresIn24Hours,
    }).returning({ id: patientInvitations.id, expiresAt: patientInvitations.expiresAt });
    if (!created) {
      throw new Error("Invitation was not created");
    }

    await auditInvitation(tx, actorId, created.id, "issue", "patient_invitation");
    return created;
  });

  return { ...invitation, token, expiresAt: invitation.expiresAt.toISOString() };
}

export async function issueStaffInvitation(
  db: Database,
  actorId: string,
  { email }: z.infer<typeof staffInvitationInput>,
  deliver?: DeliverStaffInvitation,
) {
  if (!deliver) {
    throw new HttpError(503, "El canal de invitaciones de personal no está disponible.");
  }
  const token = randomBytes(32).toString("base64url");
  const invitation = await db.transaction(async (tx) => {
    const [created] = await tx.insert(staffInvitations).values({
      email,
      tokenHash: hashToken(token),
      createdBy: actorId,
      expiresAt: expiresIn24Hours,
    }).returning({ id: staffInvitations.id, expiresAt: staffInvitations.expiresAt });
    if (!created) {
      throw new Error("Invitation was not created");
    }
    await auditInvitation(tx, actorId, created.id, "issue", "staff_invitation");
    return created;
  });

  try {
    await deliver({ email, token });
  } catch {
    throw new HttpError(503, "El canal de invitaciones de personal no está disponible.");
  }
  return { id: invitation.id, expiresAt: invitation.expiresAt.toISOString() };
}

function invalidInvitation() {
  return new HttpError(403, "La invitación no es válida o ya no está vigente.", "INVALID_INVITATION");
}

async function redeemInvitation(
  db: Database,
  input: AccountInput & { invitationToken?: string },
  registration: { kind: "staff" } | { kind: "patient"; profile: z.infer<typeof patientDetails> },
) {
  const { invitationToken, email, password } = input;
  if (!invitationToken) {
    throw new HttpError(400, "Se requiere el token de invitación.", "INVITATION_REQUIRED");
  }
  if (!/^[A-Za-z0-9_-]{43}$/.test(invitationToken)) {
    throw invalidInvitation();
  }
  const passwordHash = await hashPassword(password);
  const tokenHash = hashToken(invitationToken);

  try {
    await db.transaction(async (tx) => {
      const isPatient = registration.kind === "patient";
      const table = isPatient ? patientInvitations : staffInvitations;
      const profile = isPatient ? registration.profile : undefined;
      const [invitation] = await tx
        .select({ id: table.id })
        .from(table)
        .where(and(
          eq(table.tokenHash, tokenHash),
          eq(table.email, email),
          profile ? eq(patientInvitations.controlNumber, profile.controlNumber) : undefined,
          isNull(table.consumedAt),
        ))
        .for("update");
      if (!invitation) {
        throw invalidInvitation();
      }

      // Check the expiry after acquiring the lock to account for any time spent waiting.
      const [claimed] = await tx
        .update(table)
        .set({ consumedAt: sql`statement_timestamp()` })
        .where(and(
          eq(table.id, invitation.id),
          gt(table.expiresAt, sql`statement_timestamp()`),
        ))
        .returning({ id: table.id });
      if (!claimed) {
        throw invalidInvitation();
      }
      const account = await insertCredentialAccount(tx, input, passwordHash,
        isPatient ? "patient" : "clinician", profile);
      await auditInvitation(tx, account.id, claimed.id, "redeem",
        isPatient ? "patient_invitation" : "staff_invitation");
    });
  } catch (error) {
    if (error instanceof AccountConflict) {
      throw invalidInvitation();
    }
    throw error;
  }
}

export async function registerPatient(db: Database, input: z.infer<typeof registrationInput>) {
  const { invitationToken, email, password, givenName, familyName, ...profile } = input;
  return redeemInvitation(db, { invitationToken, email, password, givenName, familyName }, { kind: "patient", profile });
}

export async function registerStaff(db: Database, input: z.infer<typeof staffRegistrationInput>) {
  return redeemInvitation(db, input, { kind: "staff" });
}
