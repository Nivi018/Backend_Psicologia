import { randomUUID } from "node:crypto";
import { z } from "@hono/zod-openapi";
import { hashPassword } from "better-auth/crypto";
import type { Database } from "../../db/index.js";
import { account, profiles, user } from "../../db/schema.js";
import type { Actor } from "./actor.js";
import { MAX_PASSWORD_LENGTH, MIN_PASSWORD_LENGTH } from "./auth.js";

export const credentials = z.strictObject({
  email: z.string().trim().max(254).email().transform((email) => email.toLowerCase()),
  password: z.string().min(MIN_PASSWORD_LENGTH).max(MAX_PASSWORD_LENGTH),
  givenName: z.string().trim().min(1).max(100),
  familyName: z.string().trim().min(1).max(100),
});

export type IdentityTransaction = Parameters<Parameters<Database["transaction"]>[0]>[0];
export type AccountInput = z.infer<typeof credentials>;
type ProfileInput = Omit<typeof profiles.$inferInsert, "id" | "role" | "createdAt" | "givenName" | "familyName">;

export async function createCredentialAccount(db: Database, input: AccountInput, role: Actor["role"]) {
  const passwordHash = await hashPassword(input.password);
  try {
    return await db.transaction((tx) => insertCredentialAccount(tx, input, passwordHash, role));
  } catch (error) {
    if (error instanceof AccountConflict) {
      return null;
    }
    throw error;
  }
}

export async function insertCredentialAccount(
  tx: IdentityTransaction,
  input: AccountInput,
  passwordHash: string,
  role: Actor["role"],
  profile: ProfileInput = {},
) {
  const id = randomUUID();
  const now = new Date();
  const [created] = await tx
    .insert(user)
    .values({
      id,
      name: `${input.givenName} ${input.familyName}`,
      email: input.email,
      emailVerified: false,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoNothing({ target: user.email })
    .returning({ id: user.id });
  if (!created) {
    throw new AccountConflict();
  }

  const [createdProfile] = await tx
    .insert(profiles)
    .values({ ...profile, id, role, givenName: input.givenName, familyName: input.familyName })
    .onConflictDoNothing()
    .returning({ createdAt: profiles.createdAt });
  if (!createdProfile) {
    throw new AccountConflict();
  }

  await tx.insert(account).values({
    id: randomUUID(),
    userId: id,
    accountId: id,
    providerId: "credential",
    password: passwordHash,
    createdAt: now,
    updatedAt: now,
  });

  return {
    id,
    role,
    email: input.email,
    givenName: input.givenName,
    familyName: input.familyName,
    controlNumber: profile.controlNumber ?? null,
    createdAt: createdProfile.createdAt,
  };
}

export class AccountConflict extends Error {}

export { hashPassword };
