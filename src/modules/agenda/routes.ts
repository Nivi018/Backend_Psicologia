import { createRoute, OpenAPIHono, z } from '@hono/zod-openapi';
import type { Database } from '../../db/index.js';
import { validationHook } from '../../http/validation.js';
import { requireActor } from '../identity/actor.js';
import type { Auth } from '../identity/auth.js';
import {
  getAppointment,
  listAppointments,
  manageAppointment,
  requestAppointment,
  type Appointment,
} from './appointments.js';

const statusSchema = z.enum(['requested', 'confirmed', 'cancelled']);
const dateTimeSchema = z.iso.datetime({ offset: true });
const accountIdSchema = z.string().min(1).refine((id) => !id.includes('\0'));
const appointmentIdSchema = z.uuid();
const params = z.object({
  id: appointmentIdSchema.openapi({ param: { name: 'id', in: 'path' } }),
});
const appointmentSchema = z.object({
  id: appointmentIdSchema,
  patientId: accountIdSchema,
  clinicianId: accountIdSchema,
  title: z.string(),
  sessionNumber: z.number().int().nullable(),
  startsAt: dateTimeSchema,
  endsAt: dateTimeSchema,
  status: statusSchema,
  createdAt: dateTimeSchema,
  updatedAt: dateTimeSchema,
}).openapi('Appointment');

const slotDateTimeSchema = dateTimeSchema.refine((value) => {
  const year = new Date(value).getUTCFullYear();
  return year >= 1 && year <= 9999;
});
const slotSchema = z.strictObject({
  startsAt: slotDateTimeSchema.openapi({ example: '2026-12-10T09:00:00-06:00' }),
  endsAt: slotDateTimeSchema.openapi({ example: '2026-12-10T10:00:00-06:00' }),
});

function endsAfterStart({ startsAt, endsAt }: z.infer<typeof slotSchema>) {
  return Date.parse(endsAt) > Date.parse(startsAt);
}

const slotValidation = { path: ['endsAt'], message: 'El fin debe ser posterior al inicio' };
const rescheduleSchema = slotSchema.refine(endsAfterStart, slotValidation);
const detailsSchema = z.strictObject({
  title: z.string().trim().min(1).refine((title) => !title.includes('\0')),
  sessionNumber: z.number().int().min(1).max(2_147_483_647),
});
const editSchema = detailsSchema.partial()
  .refine((details) => Object.keys(details).length > 0, 'Incluye un título o número de sesión');
const requestSchema = z.strictObject({
  clinicianId: accountIdSchema,
  title: detailsSchema.shape.title,
  startsAt: slotSchema.shape.startsAt,
  endsAt: slotDateTimeSchema.optional().openapi({ description: 'Campo legado ignorado; el servidor calcula el fin.' }),
  sessionNumber: detailsSchema.shape.sessionNumber.optional().openapi({ description: 'Campo legado ignorado; el servidor numera al confirmar.' }),
});

const querySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(20),
  offset: z.coerce.number().int().min(0).max(Number.MAX_SAFE_INTEGER).default(0),
  status: statusSchema.optional(),
  patientId: accountIdSchema.optional().openapi({ description: 'Filtra por paciente dentro de la agenda propia' }),
  clinicianId: accountIdSchema.optional().openapi({ description: 'Filtra por profesional dentro de la agenda propia' }),
  rangeStart: slotDateTimeSchema.optional().openapi({ description: 'Incluye citas cuyo fin sea posterior a este instante' }),
  rangeEnd: slotDateTimeSchema.optional().openapi({ description: 'Incluye citas cuyo inicio sea anterior a este instante' }),
}).strict().refine(
  ({ rangeStart, rangeEnd }) => !rangeStart || !rangeEnd || Date.parse(rangeEnd) > Date.parse(rangeStart),
  { path: ['rangeEnd'], message: 'El fin del rango debe ser posterior al inicio' },
);

const listSchema = z.object({
  items: z.array(appointmentSchema),
  limit: z.number().int(),
  offset: z.number().int(),
  hasMore: z.boolean(),
});

const errorSchema = z.object({
  error: z.object({
    code: z.string(),
    message: z.string(),
  }),
  requestId: z.uuid(),
});

function jsonContent<T extends z.ZodType>(schema: T) {
  return { 'application/json': { schema } };
}

const appointmentResponse = {
  description: 'Cita',
  content: jsonContent(appointmentSchema),
};
const errors = {
  401: { description: 'Sesión requerida', content: jsonContent(errorSchema) },
  403: { description: 'Operación no permitida', content: jsonContent(errorSchema) },
  422: { description: 'Entrada inválida', content: jsonContent(errorSchema) },
};
const malformedJson = { description: 'Cuerpo JSON malformado', content: jsonContent(errorSchema) };
const notFound = { description: 'Cita no encontrada', content: jsonContent(errorSchema) };
const conflict = { description: 'Conflicto de horario, estado o concurrencia', content: jsonContent(errorSchema) };
const unsupportedMediaType = { description: 'Se requiere application/json', content: jsonContent(errorSchema) };
const tags = ['Agenda'];
const clinicianAction = 'Requiere sesión del profesional de la cita y asignación vigente.';

const listRoute = createRoute({
  method: 'get',
  path: '/appointments',
  tags,
  summary: 'Listar las citas propias',
  description: 'Disponible para pacientes y profesionales. Incluye el historial propio tras revocar una asignación.',
  request: { query: querySchema },
  responses: {
    200: { description: 'Página de citas por orden de inicio e ID', content: jsonContent(listSchema) },
    ...errors,
  },
});
const getRoute = createRoute({
  method: 'get',
  path: '/appointments/{id}',
  tags,
  summary: 'Consultar una cita propia',
  description: 'Disponible para ambos participantes, incluso después de revocar la asignación.',
  request: { params },
  responses: { 200: appointmentResponse, ...errors, 404: notFound },
});
const requestRoute = createRoute({
  method: 'post',
  path: '/appointments',
  tags,
  summary: 'Solicitar una cita con un profesional asignado',
  description: 'Solo el paciente puede solicitarla. El inicio debe ser futuro. Reserva 60 minutos como requested y no recibe número hasta confirmarse.',
  request: { body: { required: true, content: jsonContent(requestSchema) } },
  responses: { 201: appointmentResponse, ...errors, 400: malformedJson, 409: conflict, 415: unsupportedMediaType },
});
const editRoute = createRoute({
  method: 'patch',
  path: '/appointments/{id}',
  tags,
  summary: 'Corregir el título de una cita activa',
  description: `${clinicianAction} El número de sesión es inmutable; se admite reenviar el mismo valor por compatibilidad.`,
  request: { params, body: { required: true, content: jsonContent(editSchema) } },
  responses: { 200: appointmentResponse, ...errors, 400: malformedJson, 404: notFound, 409: conflict, 415: unsupportedMediaType },
});
const confirmRoute = createRoute({
  method: 'post',
  path: '/appointments/{id}/confirm',
  tags,
  summary: 'Confirmar una cita solicitada y asignar su número de sesión',
  description: clinicianAction,
  request: { params },
  responses: { 200: appointmentResponse, ...errors, 404: notFound, 409: conflict },
});
const rescheduleRoute = createRoute({
  method: 'post',
  path: '/appointments/{id}/reschedule',
  tags,
  summary: 'Cambiar el horario de una cita activa sin cambiar su estado',
  description: clinicianAction,
  request: { params, body: { required: true, content: jsonContent(rescheduleSchema) } },
  responses: { 200: appointmentResponse, ...errors, 400: malformedJson, 404: notFound, 409: conflict, 415: unsupportedMediaType },
});
const cancelRoute = createRoute({
  method: 'post',
  path: '/appointments/{id}/cancel',
  tags,
  summary: 'Cancelar una cita activa',
  description: clinicianAction,
  request: { params },
  responses: { 200: appointmentResponse, ...errors, 404: notFound, 409: conflict },
});

function serializeAppointment(appointment: Appointment): z.infer<typeof appointmentSchema> {
  return {
    ...appointment,
    startsAt: appointment.startsAt.toISOString(),
    endsAt: appointment.endsAt.toISOString(),
    createdAt: appointment.createdAt.toISOString(),
    updatedAt: appointment.updatedAt.toISOString(),
  };
}

function parseSlot({ startsAt, endsAt }: z.infer<typeof slotSchema>) {
  return { startsAt: new Date(startsAt), endsAt: new Date(endsAt) };
}

export function createAgendaRoutes(db: Database, auth: Auth) {
  const routes = new OpenAPIHono({ defaultHook: validationHook });

  routes.openapi(listRoute, async (c) => {
    const actor = await requireActor(db, auth, c.req.raw.headers);
    const { rangeStart, rangeEnd, ...query } = c.req.valid('query');
    const page = await listAppointments(db, actor, {
      ...query,
      ...(rangeStart ? { rangeStart: new Date(rangeStart) } : {}),
      ...(rangeEnd ? { rangeEnd: new Date(rangeEnd) } : {}),
    });
    return c.json({ ...page, items: page.items.map(serializeAppointment) }, 200);
  });
  routes.openapi(getRoute, async (c) => {
    const actor = await requireActor(db, auth, c.req.raw.headers);
    const appointment = await getAppointment(db, actor, c.req.valid('param').id);
    return c.json(serializeAppointment(appointment), 200);
  });
  routes.openapi(requestRoute, async (c) => {
    const actor = await requireActor(db, auth, c.req.raw.headers);
    const { clinicianId, title, startsAt } = c.req.valid('json');
    const appointment = await requestAppointment(db, actor, { clinicianId, title, startsAt: new Date(startsAt) });
    return c.json(serializeAppointment(appointment), 201);
  });
  routes.openapi(editRoute, async (c) => {
    const actor = await requireActor(db, auth, c.req.raw.headers);
    const appointment = await manageAppointment(db, actor, c.req.valid('param').id, {
      type: 'edit', details: c.req.valid('json'),
    });
    return c.json(serializeAppointment(appointment), 200);
  });
  routes.openapi(confirmRoute, async (c) => {
    const actor = await requireActor(db, auth, c.req.raw.headers);
    const appointment = await manageAppointment(db, actor, c.req.valid('param').id, { type: 'confirm' });
    return c.json(serializeAppointment(appointment), 200);
  });
  routes.openapi(rescheduleRoute, async (c) => {
    const actor = await requireActor(db, auth, c.req.raw.headers);
    const appointment = await manageAppointment(db, actor, c.req.valid('param').id, {
      type: 'reschedule',
      slot: parseSlot(c.req.valid('json')),
    });
    return c.json(serializeAppointment(appointment), 200);
  });
  routes.openapi(cancelRoute, async (c) => {
    const actor = await requireActor(db, auth, c.req.raw.headers);
    const appointment = await manageAppointment(db, actor, c.req.valid('param').id, { type: 'cancel' });
    return c.json(serializeAppointment(appointment), 200);
  });

  return routes;
}
