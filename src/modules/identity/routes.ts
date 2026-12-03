import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import { and, asc, desc, eq, gt, inArray, isNull, sql } from "drizzle-orm";
import type { MiddlewareHandler } from "hono";
import type { Database } from "../../db/index.js";
import { assignments, auditEvents, profiles, session, user } from "../../db/schema.js";
import { HttpError } from "../../http/errors.js";
import { validationHook } from "../../http/validation.js";
import { requireActor } from "./actor.js";
import { documentBetterAuth, postAuthPaths } from "./auth-openapi.js";
import { assignPatient, revokeAssignment, serializeAssignment } from "./assignments.js";
import { AUTH_BASE_PATH, type Auth } from "./auth.js";
import {
  invitationInput, issuePatientInvitation, issueStaffInvitation, registerPatient, registerStaff, registrationInput,
  staffInvitationInput, staffRegistrationInput, type DeliverStaffInvitation,
} from "./invitations.js";

const accountId = z.string().min(1).max(128).refine((value) => !value.includes("\0"));
const role = z.enum(["patient", "clinician", "admin"]);
const dateTime = z.iso.datetime();
const status = z.object({ status: z.literal(true) });
const page = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(20),
  offset: z.coerce.number().int().nonnegative().max(1_000_000).default(0),
});
const accountSummary = z.object({
  id: accountId,
  email: z.string(),
  role,
  givenName: z.string(),
  familyName: z.string(),
  controlNumber: z.string().nullable(),
  createdAt: dateTime,
});
const profileResponse = accountSummary.extend({
  phone: z.string().nullable(),
  sex: z.string().nullable(),
  age: z.number().int().nullable(),
  maritalStatus: z.string().nullable(),
  address: z.string().nullable(),
  program: z.string().nullable(),
  modality: z.string().nullable(),
  semester: z.number().int().nullable(),
});
const assignmentDetails = z.object({
  id: z.uuid(),
  patientId: accountId,
  clinicianId: accountId,
  assignedBy: accountId,
  assignedAt: dateTime,
  revokedBy: accountId.nullable(),
  revokedAt: dateTime.nullable(),
});
const assignmentName = z.object({
  assignmentId: z.uuid(),
  givenName: z.string(),
  familyName: z.string(),
});
const ownAssignment = z.union([
  assignmentName.extend({ clinicianId: accountId }),
  assignmentName.extend({ patientId: accountId, controlNumber: z.string().nullable() }),
]);
const sessionDetails = z.object({ id: accountId, createdAt: dateTime, expiresAt: dateTime });
const accountSummaryColumns = {
  id: profiles.id,
  email: user.email,
  role: profiles.role,
  givenName: profiles.givenName,
  familyName: profiles.familyName,
  controlNumber: profiles.controlNumber,
  createdAt: profiles.createdAt,
};

function jsonContent<T extends z.ZodType>(schema: T) {
  return { "application/json": { schema } };
}

function jsonBody<T extends z.ZodType>(schema: T) {
  return { required: true, content: jsonContent(schema) };
}

function jsonResponse<T extends z.ZodType>(schema: T, description: string) {
  return { description, content: jsonContent(schema) };
}

function paginated<T extends z.ZodType>(schema: T) {
  return z.object({ items: z.array(schema), limit: z.number().int(), offset: z.number().int(), hasMore: z.boolean() });
}

function pageResult<T>(rows: T[], limit: number, offset: number) {
  return { items: rows.slice(0, limit), limit, offset, hasMore: rows.length > limit };
}

async function authResponse(auth: Auth, request: Request, path: string) {
  const response = await auth.handler(request);
  if (!response.ok || (path !== "/sign-in/email" && path !== "/get-session" && path !== "/change-password")) {
    return response;
  }

  const result = await response.json() as null | {
    user?: unknown;
    session?: { id: string; createdAt: string; expiresAt: string } | null;
    redirect?: boolean;
    url?: string;
  };
  let body = null;
  if (result) {
    if (path === "/get-session") {
      const session = result.session;
      body = {
        user: result.user,
        session: session ? { id: session.id, createdAt: session.createdAt, expiresAt: session.expiresAt } : null,
      };
    } else if (path === "/sign-in/email") {
      body = { user: result.user, redirect: result.redirect, url: result.url };
    } else {
      body = { user: result.user };
    }
  }
  const headers = new Headers(response.headers);
  headers.delete("content-length");
  return new Response(JSON.stringify(body), { status: response.status, headers });
}

export function createIdentityRoutes(db: Database, auth: Auth, deliverStaffInvitation?: DeliverStaffInvitation) {
  const routes = new OpenAPIHono<{ Variables: { adminId: string } }>({ defaultHook: validationHook });
  documentBetterAuth(routes.openAPIRegistry);

  const checkOrigin: MiddlewareHandler = async (c, next) => {
    c.header("Cache-Control", "no-store");
    if (c.req.method !== "GET" && c.req.method !== "HEAD" && c.req.method !== "OPTIONS") {
      const origin = c.req.header("Origin");
      const valid = origin === undefined
        ? !c.req.header("Cookie") && c.req.header("Sec-Fetch-Site") !== "cross-site"
        : origin === auth.options.baseURL || auth.options.trustedOrigins?.includes(origin);
      if (!valid) {
        throw new HttpError(403, "Origen no permitido.");
      }
    }
    await next();
  };
  routes.use("/me/*", checkOrigin);
  routes.use("/admin/*", checkOrigin);

  // This is a local deployment without a trusted client-IP source. A bounded,
  // per-process registration limit applies independently of request headers.
  let registrationWindowEnd = 0;
  let registrationAttempts = 0;
  const limitRegistration: MiddlewareHandler = async (c, next) => {
    c.header("Cache-Control", "no-store");
    if (c.req.method === "POST") {
      const now = Date.now();
      if (now >= registrationWindowEnd) {
        registrationAttempts = 0;
        registrationWindowEnd = now + 60_000;
      }
      if (registrationAttempts >= 20) {
        c.header("Retry-After", String(Math.ceil((registrationWindowEnd - now) / 1000)));
        throw new HttpError(429, "Demasiados intentos de registro.");
      }
      registrationAttempts += 1;
    }
    await next();
  };
  routes.use("/patients/register", limitRegistration);
  routes.use("/staff/register", limitRegistration);

  routes.use("/admin/*", async (c, next) => {
    const actor = await requireActor(db, auth, c.req.raw.headers);
    if (actor.role !== "admin") {
      throw new HttpError(403, "Acceso denegado.");
    }
    c.set("adminId", actor.id);
    await next();
  });

  routes.on(["GET", "POST"], "/auth/*", async (c) => {
    c.header("Cache-Control", "no-store");
    c.header("Referrer-Policy", "no-referrer");
    const path = new URL(c.req.url).pathname.slice(AUTH_BASE_PATH.length);
    const allowed = c.req.method === "GET"
      ? path === "/get-session" || /^\/reset-password\/[A-Za-z0-9_-]+$/.test(path)
      : postAuthPaths.has(path);
    if (!allowed) {
      throw new HttpError(404, "Recurso no encontrado.");
    }
    return authResponse(auth, c.req.raw, path);
  });

  routes.openapi(createRoute({
    method: "post",
    path: "/patients/register",
    tags: ["Identidad"],
    security: [],
    request: { body: jsonBody(registrationInput) },
    responses: {
      201: jsonResponse(status, "Cuenta de paciente creada."),
      400: { description: "Falta el token de la invitación." },
      403: { description: "Invitación inválida, vencida o utilizada." },
      422: { description: "Datos de registro inválidos." },
      429: { description: "Límite de intentos alcanzado." },
    },
  }), async (c) => {
    await registerPatient(db, c.req.valid("json"));
    return c.json({ status: true as const }, 201);
  });

  routes.openapi(createRoute({
    method: "post",
    path: "/staff/register",
    tags: ["Identidad"],
    security: [],
    request: { body: jsonBody(staffRegistrationInput) },
    responses: {
      201: jsonResponse(status, "Cuenta de profesional clínico creada."),
      400: { description: "Falta el token de la invitación." },
      403: { description: "Invitación inválida, vencida o utilizada." },
      422: { description: "Datos de registro inválidos." },
      429: { description: "Límite de intentos alcanzado." },
    },
  }), async (c) => {
    await registerStaff(db, c.req.valid("json"));
    return c.json({ status: true as const }, 201);
  });

  routes.openapi(createRoute({
    method: "get",
    path: "/me",
    tags: ["Identidad"],
    responses: {
      200: jsonResponse(profileResponse, "Perfil de la cuenta autenticada."),
      401: { description: "Sesión inválida." },
      403: { description: "Perfil no disponible." },
    },
  }), async (c) => {
    c.header("Cache-Control", "no-store");
    const actor = await requireActor(db, auth, c.req.raw.headers);
    const [profile] = await db.select({
      ...accountSummaryColumns,
      phone: profiles.phone,
      sex: profiles.sex,
      age: profiles.age,
      maritalStatus: profiles.maritalStatus,
      address: profiles.address,
      program: profiles.program,
      modality: profiles.modality,
      semester: profiles.semester,
    }).from(profiles).innerJoin(user, eq(user.id, profiles.id))
      .where(eq(profiles.id, actor.id));
    if (!profile) {
      throw new HttpError(403, "Perfil no disponible.");
    }
    return c.json({ ...profile, createdAt: profile.createdAt.toISOString() }, 200);
  });

  routes.openapi(createRoute({
    method: "get",
    path: "/me/assignments",
    tags: ["Identidad"],
    responses: {
      200: jsonResponse(z.array(ownAssignment), "Contrapartes con una asignación vigente."),
      401: { description: "Sesión inválida." },
      403: { description: "Requiere una cuenta de paciente o profesional clínico." },
    },
  }), async (c) => {
    const actor = await requireActor(db, auth, c.req.raw.headers);
    if (actor.role === "admin") {
      throw new HttpError(403, "Acceso denegado.");
    }
    const isPatient = actor.role === "patient";
    const ownId = isPatient ? assignments.patientId : assignments.clinicianId;
    const counterpartId = isPatient ? assignments.clinicianId : assignments.patientId;
    const rows = await db.select({
      assignmentId: assignments.id,
      id: counterpartId,
      givenName: profiles.givenName,
      familyName: profiles.familyName,
      controlNumber: profiles.controlNumber,
    }).from(assignments).innerJoin(profiles, eq(profiles.id, counterpartId))
      .where(and(eq(ownId, actor.id), isNull(assignments.revokedAt), eq(profiles.role, isPatient ? "clinician" : "patient")))
      .orderBy(asc(profiles.familyName), asc(profiles.givenName), asc(assignments.id));
    return c.json(rows.map(({ id, controlNumber, ...assignment }) => isPatient
      ? { ...assignment, clinicianId: id }
      : { ...assignment, patientId: id, controlNumber }), 200);
  });

  routes.openapi(createRoute({
    method: "get",
    path: "/me/sessions",
    tags: ["Identidad"],
    responses: {
      200: jsonResponse(z.array(sessionDetails), "Sesiones vigentes de la cuenta autenticada."),
      401: { description: "Sesión inválida." },
      403: { description: "Perfil no disponible." },
    },
  }), async (c) => {
    const actor = await requireActor(db, auth, c.req.raw.headers);
    const rows = await db.select({ id: session.id, expiresAt: session.expiresAt, createdAt: session.createdAt })
      .from(session).where(and(eq(session.userId, actor.id), gt(session.expiresAt, sql`now()`)))
      .orderBy(desc(session.createdAt), asc(session.id));
    return c.json(rows.map(({ id, createdAt, expiresAt }) => ({
      id, createdAt: createdAt.toISOString(), expiresAt: expiresAt.toISOString(),
    })), 200);
  });

  routes.openapi(createRoute({
    method: "delete",
    path: "/me/sessions/{id}",
    tags: ["Identidad"],
    request: { params: z.object({ id: accountId }) },
    responses: {
      200: jsonResponse(status, "Sesión revocada."),
      401: { description: "Sesión inválida." },
      403: { description: "Perfil no disponible." },
      404: { description: "Sesión vigente no encontrada." },
    },
  }), async (c) => {
    const actor = await requireActor(db, auth, c.req.raw.headers);
    const { id } = c.req.valid("param");
    const [revoked] = await db.delete(session)
      .where(and(eq(session.id, id), eq(session.userId, actor.id), gt(session.expiresAt, sql`now()`)))
      .returning({ id: session.id });
    if (!revoked) {
      throw new HttpError(404, "Sesión vigente no encontrada.");
    }
    return c.json({ status: true as const }, 200);
  });

  routes.openapi(createRoute({
    method: "post",
    path: "/admin/patient-invitations",
    tags: ["Administración"],
    request: { body: jsonBody(invitationInput) },
    responses: {
      201: jsonResponse(z.object({ id: z.uuid(), token: z.string(), expiresAt: dateTime }),
        "Invitación válida por 24 horas. El token solo se entrega en esta respuesta."),
      401: { description: "Sesión inválida." },
      403: { description: "Requiere permiso de administrador." },
    },
  }), async (c) => {
    return c.json(await issuePatientInvitation(db, c.get("adminId"), c.req.valid("json")), 201);
  });

  for (const [path, roles, description] of [
    ["/admin/patients", ["patient"], "Listado de cuentas de pacientes."],
    ["/admin/staff", ["clinician", "admin"], "Listado de cuentas del personal."],
  ] as const) {
    routes.openapi(createRoute({
      method: "get",
      path,
      tags: ["Administración"],
      request: { query: page },
      responses: {
        200: jsonResponse(paginated(accountSummary), description),
        401: { description: "Sesión inválida." },
        403: { description: "Requiere permiso de administrador." },
      },
    }), async (c) => {
      const { limit, offset } = c.req.valid("query");
      const rows = await db.select(accountSummaryColumns)
        .from(profiles).innerJoin(user, eq(user.id, profiles.id))
        .where(inArray(profiles.role, roles)).orderBy(asc(profiles.createdAt), asc(profiles.id))
        .limit(limit + 1).offset(offset);
      return c.json(pageResult(rows.map((row) => ({ ...row, createdAt: row.createdAt.toISOString() })), limit, offset), 200);
    });
  }

  routes.openapi(createRoute({
    method: "post",
    path: "/admin/staff",
    tags: ["Administración"],
    request: { body: jsonBody(staffInvitationInput) },
    responses: {
      201: jsonResponse(z.object({ id: z.uuid(), expiresAt: dateTime }),
        "Invitación de profesional entregada al canal privado; el token no se incluye."),
      401: { description: "Sesión inválida." },
      403: { description: "Requiere permiso de administrador." },
      503: { description: "Canal de entrega no disponible." },
    },
  }), async (c) => {
    return c.json(await issueStaffInvitation(db, c.get("adminId"), c.req.valid("json"), deliverStaffInvitation), 201);
  });

  routes.openapi(createRoute({
    method: "delete",
    path: "/admin/staff/{id}/sessions",
    tags: ["Administración"],
    request: { params: z.object({ id: accountId }) },
    responses: {
      200: jsonResponse(status, "Sesiones del profesional revocadas."),
      401: { description: "Sesión inválida." },
      403: { description: "Requiere permiso de administrador." },
      404: { description: "Profesional no encontrado." },
    },
  }), async (c) => {
    const { id } = c.req.valid("param");
    await db.transaction(async (tx) => {
      const [clinician] = await tx.select({ id: profiles.id }).from(profiles)
        .where(and(eq(profiles.id, id), eq(profiles.role, "clinician"))).for("share");
      if (!clinician) {
        throw new HttpError(404, "Profesional no encontrado.");
      }
      await tx.delete(session).where(eq(session.userId, id));
      await tx.insert(auditEvents).values({
        actorId: c.get("adminId"),
        action: "revoke_sessions",
        resourceType: "staff",
        resourceId: id,
        outcome: "allowed",
      });
    });
    return c.json({ status: true as const }, 200);
  });

  routes.openapi(createRoute({
    method: "get",
    path: "/admin/assignments",
    tags: ["Administración"],
    request: {
      query: page.extend({
        patientId: accountId.optional(),
        clinicianId: accountId.optional(),
        includeRevoked: z.enum(["true", "false"]).default("false"),
      }),
    },
    responses: {
      200: jsonResponse(paginated(assignmentDetails), "Listado de asignaciones clínicas."),
      401: { description: "Sesión inválida." },
      403: { description: "Requiere permiso de administrador." },
    },
  }), async (c) => {
    const { patientId, clinicianId, includeRevoked, limit, offset } = c.req.valid("query");
    const rows = await db.select().from(assignments).where(and(
      patientId ? eq(assignments.patientId, patientId) : undefined,
      clinicianId ? eq(assignments.clinicianId, clinicianId) : undefined,
      includeRevoked === "false" ? isNull(assignments.revokedAt) : undefined,
    )).orderBy(desc(assignments.assignedAt), asc(assignments.id)).limit(limit + 1).offset(offset);
    return c.json(pageResult(rows.map(serializeAssignment), limit, offset), 200);
  });

  routes.openapi(createRoute({
    method: "post",
    path: "/admin/assignments",
    tags: ["Administración"],
    request: { body: jsonBody(z.strictObject({ patientId: accountId, clinicianId: accountId })) },
    responses: {
      201: jsonResponse(assignmentDetails, "Asignación creada."),
      401: { description: "Sesión inválida." },
      403: { description: "Requiere permiso de administrador." },
      404: { description: "Paciente o profesional no encontrado." },
      409: { description: "La asignación ya está vigente." },
    },
  }), async (c) => {
    const assignment = await assignPatient(db, c.get("adminId"), c.req.valid("json"));
    return c.json(serializeAssignment(assignment), 201);
  });

  routes.openapi(createRoute({
    method: "post",
    path: "/admin/assignments/{id}/revoke",
    tags: ["Administración"],
    request: { params: z.object({ id: z.uuid() }) },
    responses: {
      200: jsonResponse(assignmentDetails, "Asignación revocada."),
      401: { description: "Sesión inválida." },
      403: { description: "Requiere permiso de administrador." },
      404: { description: "No se encontró una asignación vigente." },
    },
  }), async (c) => {
    const assignment = await revokeAssignment(db, c.get("adminId"), c.req.valid("param").id);
    return c.json(serializeAssignment(assignment), 200);
  });

  return routes;
}
