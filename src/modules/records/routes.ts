import { createRoute, OpenAPIHono, z } from '@hono/zod-openapi';
import type { Database } from '../../db/index.js';
import { validationHook } from '../../http/validation.js';
import { requireActor } from '../identity/actor.js';
import type { Auth } from '../identity/auth.js';
import { changeRecord, createRecord, getRecord, listRecords, recordJson } from './records.js';

const maxInteger = 2_147_483_647;
const patientId = z.string().min(1).refine((value) => !value.includes('\0'));
const recordId = z.string().uuid();
const version = z.number().int().min(1).max(maxInteger);
const sessionCount = z.number().int().min(0).max(maxInteger);
const note = z.string().max(4_000).refine((value) => !value.includes('\0')).nullable();
const params = z.object({
  id: recordId.openapi({ param: { name: 'id', in: 'path' } }),
});
const recordSchema = z.object({
  id: recordId,
  patientId,
  version,
  sessionCount,
  consultationReason: z.string().nullable(),
  triggers: z.string().nullable(),
  orientationPlan: z.string().nullable(),
  followUp: z.string().nullable(),
  archivedAt: z.string().datetime().nullable(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
}).openapi('ClinicalRecord');

const createSchema = z.object({
  patientId,
  sessionCount: sessionCount.default(0),
  consultationReason: note.default(null),
  triggers: note.default(null),
  orientationPlan: note.default(null),
  followUp: note.default(null),
}).strict();
const updateSchema = z.object({
  sessionCount,
  consultationReason: note,
  triggers: note,
  orientationPlan: note,
  followUp: note,
}).partial().extend({ version }).strict().refine(
  (body) => Object.keys(body).length > 1,
  { message: 'Incluye al menos un campo clínico para actualizar' },
);
const archiveSchema = z.object({ version }).strict();
const querySchema = z.object({
  patientId: patientId.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  cursor: recordId.optional(),
  includeArchived: z.enum(['true', 'false']).default('false'),
}).strict();
const listSchema = z.object({
  items: z.array(recordSchema),
  limit: z.number().int(),
  nextCursor: recordId.nullable(),
});
const errorSchema = z.object({
  error: z.object({ code: z.string(), message: z.string() }),
  requestId: z.string(),
});

function jsonContent<T extends z.ZodType>(schema: T) {
  return { 'application/json': { schema } };
}

const tags = ['Expedientes'];
const recordResponse = { description: 'Expediente clínico', content: jsonContent(recordSchema) };
const errors = {
  401: { description: 'Sesión requerida', content: jsonContent(errorSchema) },
  403: { description: 'Operación no permitida', content: jsonContent(errorSchema) },
  422: { description: 'Entrada inválida', content: jsonContent(errorSchema) },
};
const writeErrors = {
  400: { description: 'JSON inválido', content: jsonContent(errorSchema) },
  413: { description: 'Cuerpo demasiado grande', content: jsonContent(errorSchema) },
};
const notFound = { description: 'Expediente no encontrado o fuera de la asignación vigente', content: jsonContent(errorSchema) };
const conflict = { description: 'Versión desactualizada o expediente archivado', content: jsonContent(errorSchema) };

const listRoute = createRoute({
  method: 'get',
  path: '/records',
  tags,
  summary: 'Listar expedientes de pacientes con asignación vigente',
  description: 'Por defecto excluye los archivados. Envía nextCursor como cursor con los mismos filtros para continuar.',
  request: { query: querySchema },
  responses: {
    200: { description: 'Página de expedientes por orden de ID', content: jsonContent(listSchema) },
    ...errors,
  },
});
const getRoute = createRoute({
  method: 'get',
  path: '/records/{id}',
  tags,
  summary: 'Consultar un expediente asignado, incluso si está archivado',
  request: { params },
  responses: { 200: recordResponse, ...errors, 404: notFound },
});
const createRecordRoute = createRoute({
  method: 'post',
  path: '/records',
  tags,
  summary: 'Crear un expediente para un paciente asignado',
  request: { body: { required: true, content: jsonContent(createSchema) } },
  responses: { 201: recordResponse, ...errors, ...writeErrors },
});
const updateRoute = createRoute({
  method: 'patch',
  path: '/records/{id}',
  tags,
  summary: 'Actualizar los campos clínicos de la versión indicada',
  request: { params, body: { required: true, content: jsonContent(updateSchema) } },
  responses: { 200: recordResponse, ...errors, ...writeErrors, 404: notFound, 409: conflict },
});
const archiveRoute = createRoute({
  method: 'post',
  path: '/records/{id}/archive',
  tags,
  summary: 'Archivar la versión indicada del expediente',
  request: { params, body: { required: true, content: jsonContent(archiveSchema) } },
  responses: { 200: recordResponse, ...errors, ...writeErrors, 404: notFound, 409: conflict },
});

export function createRecordRoutes(db: Database, auth: Auth) {
  const routes = new OpenAPIHono({ defaultHook: validationHook });

  routes.openapi(listRoute, async (c) => {
    const actor = await requireActor(db, auth, c.req.raw.headers);
    const { includeArchived, ...query } = c.req.valid('query');
    const page = await listRecords(db, actor, { ...query, includeArchived: includeArchived === 'true' });
    return c.json({ ...page, items: page.items.map(recordJson) }, 200);
  });
  routes.openapi(getRoute, async (c) => {
    const actor = await requireActor(db, auth, c.req.raw.headers);
    const record = await getRecord(db, actor, c.req.valid('param').id);
    return c.json(recordJson(record), 200);
  });
  routes.openapi(createRecordRoute, async (c) => {
    const actor = await requireActor(db, auth, c.req.raw.headers);
    const record = await createRecord(db, actor, c.req.valid('json'));
    return c.json(recordJson(record), 201);
  });
  routes.openapi(updateRoute, async (c) => {
    const actor = await requireActor(db, auth, c.req.raw.headers);
    const { version, ...fields } = c.req.valid('json');
    const record = await changeRecord(db, actor, c.req.valid('param').id, version, { type: 'update', fields });
    return c.json(recordJson(record), 200);
  });
  routes.openapi(archiveRoute, async (c) => {
    const actor = await requireActor(db, auth, c.req.raw.headers);
    const { version } = c.req.valid('json');
    const record = await changeRecord(db, actor, c.req.valid('param').id, version, { type: 'archive' });
    return c.json(recordJson(record), 200);
  });

  return routes;
}
