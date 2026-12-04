import { and, eq } from "drizzle-orm";
import type { Database } from "../../db/index.js";
import { profiles } from "../../db/schema.js";

type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];

// Serialize patient writes without blocking foreign keys that reference the profile.
export async function lockPatient(tx: Transaction, patientId: string) {
  const [patient] = await tx.select({ id: profiles.id }).from(profiles)
    .where(and(eq(profiles.id, patientId), eq(profiles.role, "patient")))
    .for("no key update");
  return patient !== undefined;
}
