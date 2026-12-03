import { createRoute, z, type OpenAPIHono } from '@hono/zod-openapi';
import { MAX_PASSWORD_LENGTH, MIN_PASSWORD_LENGTH } from './auth.js';

const email = z.email().openapi({ example: 'admin@psicologia.test' });
const password = z.string().openapi({ format: 'password' });
const newPassword = password.min(MIN_PASSWORD_LENGTH).max(MAX_PASSWORD_LENGTH);
const authUser = z.object({
  id: z.string(),
  name: z.string(),
  email: z.email(),
  emailVerified: z.boolean(),
}).passthrough();
const success = z.object({ success: z.boolean() });
const status = z.object({ status: z.boolean() });

const operations = {
  '/sign-in/email': {
    summary: 'Iniciar sesión por correo',
    description: 'Introduce tus credenciales y pulsa Execute. El navegador guarda automáticamente la cookie HttpOnly; no uses Authorize para pegar un token.',
    body: z.object({ email, password, rememberMe: z.boolean().optional() }),
    result: z.object({ user: authUser, redirect: z.boolean() }),
    public: true,
  },
  '/sign-out': {
    summary: 'Cerrar sesión',
    body: undefined,
    result: success,
    public: false,
  },
  '/change-password': {
    summary: 'Cambiar contraseña',
    body: z.object({ currentPassword: password, newPassword, revokeOtherSessions: z.boolean().optional() }),
    result: z.object({ user: authUser }),
    public: false,
  },
  '/request-password-reset': {
    summary: 'Solicitar recuperación de contraseña',
    description: 'En local el enlace se entrega en la bandeja privada. En Swagger puedes usar el token del enlace directamente en la operación de restablecimiento.',
    body: z.object({ email, redirectTo: z.string().optional() }),
    result: status.extend({ message: z.string() }),
    public: true,
  },
  '/reset-password': {
    summary: 'Restablecer contraseña con un token',
    body: z.object({ newPassword, token: z.string() }),
    result: status,
    public: true,
  },
  '/revoke-sessions': {
    summary: 'Revocar todas las sesiones de la cuenta',
    body: undefined,
    result: status,
    public: false,
  },
  '/revoke-other-sessions': {
    summary: 'Revocar las demás sesiones de la cuenta',
    body: undefined,
    result: status,
    public: false,
  },
} as const;

export const postAuthPaths = new Set<string>(Object.keys(operations));

export function documentBetterAuth(registry: OpenAPIHono['openAPIRegistry']) {
  for (const [suffix, operation] of Object.entries(operations)) {
    registry.registerPath(createRoute({
      method: 'post',
      path: `/auth${suffix}`,
      tags: ['Sesión'],
      summary: operation.summary,
      ...('description' in operation ? { description: operation.description } : {}),
      ...(operation.public ? { security: [] } : {}),
      ...(operation.body ? {
        request: { body: { required: true, content: { 'application/json': { schema: operation.body } } } },
      } : {}),
      responses: {
        200: { description: 'Operación completada', content: { 'application/json': { schema: operation.result } } },
        400: { description: 'Datos o token inválidos' },
        401: { description: 'Credenciales o sesión no válidas' },
        403: { description: 'Origen u operación no permitidos' },
        429: { description: 'Demasiados intentos' },
      },
    }));
  }

  registry.registerPath(createRoute({
    method: 'get',
    path: '/auth/get-session',
    tags: ['Sesión'],
    summary: 'Consultar el estado de la sesión en el navegador',
    security: [],
    responses: {
      200: {
        description: 'Sesión vigente o null si no hay sesión',
        content: {
          'application/json': {
            schema: z.object({
              user: authUser,
              session: z.object({ id: z.string(), createdAt: z.iso.datetime(), expiresAt: z.iso.datetime() }),
            }).nullable(),
          },
        },
      },
    },
  }));

  registry.registerPath(createRoute({
    method: 'get',
    path: '/auth/reset-password/{token}',
    tags: ['Sesión'],
    summary: 'Abrir el enlace de recuperación',
    security: [],
    request: {
      params: z.object({ token: z.string() }),
      query: z.object({ callbackURL: z.string() }),
    },
    responses: { 302: { description: 'Redirección al destino de recuperación permitido' } },
  }));
}
