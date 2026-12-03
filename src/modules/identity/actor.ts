import { eq } from "drizzle-orm";
import type { Database } from "../../db/index.js";
import { profiles } from "../../db/schema.js";
import { HttpError } from "../../http/errors.js";
import type { Auth } from "./auth.js";

export type Actor = {
  id: string;
  role: "patient" | "clinician" | "admin";
};

export async function requireActor(db: Database, auth: Auth, headers: Headers): Promise<Actor> {
  const session = await auth.api.getSession({
    headers,
    query: { disableCookieCache: true, disableRefresh: true },
  });

  if (!session) {
    throw new HttpError(401, "Se requiere una sesión válida.");
  }

  const id = session.user.id;
  const [profile] = await db.select({ role: profiles.role }).from(profiles).where(eq(profiles.id, id));
  if (!profile) {
    throw new HttpError(403, "Acceso denegado.");
  }

  return { id, role: profile.role };
}
