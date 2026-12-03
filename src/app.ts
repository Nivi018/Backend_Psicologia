import { createRoute, OpenAPIHono, z } from '@hono/zod-openapi';
import { sql } from 'drizzle-orm';
import { bodyLimit } from 'hono/body-limit';
import { cors } from 'hono/cors';
import type { Database } from './db/index.js';
import { errorResponse, handleError } from './http/errors.js';
import { checkOrigin, trackRequest } from './http/request.js';
import { mountSwagger } from './http/swagger.js';
import { validationHook } from './http/validation.js';
import type { Auth } from './modules/identity/auth.js';
import { createIdentityRoutes } from './modules/identity/routes.js';
import { createAgendaRoutes } from './modules/agenda/routes.js';
import { createRecordRoutes } from './modules/records/routes.js';

const apiPrefix = '/api/v1';
const healthy = { status: 'ok' } as const;
const healthyResponse = {
  description: 'Comprobación exitosa',
  content: { 'application/json': { schema: z.object({ status: z.literal('ok') }) } },
};
const unavailableResponse = {
  description: 'PostgreSQL no disponible',
  content: {
    'application/json': {
      schema: z.object({
        error: z.object({ code: z.string(), message: z.string() }),
        requestId: z.uuid(),
      }),
    },
  },
};

export function createApp({ db, auth, trustedOrigins, deliverStaffInvitation }: {
  db: Database;
  auth: Auth;
  trustedOrigins: string[];
  deliverStaffInvitation?: (value: { email: string; token: string }) => Promise<void>;
}) {
  const app = new OpenAPIHono({ defaultHook: validationHook });
  const api = new OpenAPIHono({ defaultHook: validationHook });
  const origins = new Set(trustedOrigins);

  app.onError(handleError);
  app.notFound((c) => errorResponse(c, 404));
  app.use('*', trackRequest);
  app.use(`${apiPrefix}/*`, cors({
    origin: (origin) => origins.has(origin) ? origin : undefined,
    credentials: true,
    allowMethods: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowHeaders: ['Content-Type', 'If-Match'],
    exposeHeaders: ['X-Request-Id', 'ETag', 'Retry-After'],
  }));
  app.use(`${apiPrefix}/*`, checkOrigin(origins));
  app.use(`${apiPrefix}/*`, bodyLimit({
    maxSize: 256 * 1024,
    onError: (c) => errorResponse(c, 413),
  }));
  app.use(`${apiPrefix}/auth/*`, async (c, next) => {
    await next();
    if (c.res.status >= 500) {
      c.header('Content-Length', undefined);
      c.res = errorResponse(c, c.res.status === 503 ? 503 : 500);
    }
  });

  api.openapi(createRoute({
    method: 'get',
    path: '/health/live',
    tags: ['Salud'],
    security: [],
    responses: { 200: healthyResponse },
  }), (c) => c.json(healthy, 200));
  api.openapi(createRoute({
    method: 'get',
    path: '/health/ready',
    tags: ['Salud'],
    security: [],
    responses: { 200: healthyResponse, 503: unavailableResponse },
  }), async (c) => {
    try {
      await db.execute(sql`select 1`);
    } catch {
      return errorResponse(c, 503);
    }

    return c.json(healthy, 200);
  });

  api.route('/', createIdentityRoutes(db, auth, deliverStaffInvitation));
  api.route('/', createAgendaRoutes(db, auth));
  api.route('/', createRecordRoutes(db, auth));
  app.route(apiPrefix, api);

  if (process.env.NODE_ENV !== 'production') {
    app.openAPIRegistry.registerComponent('securitySchemes', 'sessionCookie', {
      type: 'apiKey',
      in: 'cookie',
      name: 'better-auth.session_token',
      description: 'Inicia sesión en POST /api/v1/auth/sign-in/email. El navegador enviará la cookie automáticamente desde este mismo origen.',
    });
    app.get(`${apiPrefix}/openapi.json`, (c) => c.json(app.getOpenAPIDocument({
      openapi: '3.0.3',
      info: {
        title: 'API de Psicología',
        version: '1.0.0',
        description: 'Para probar operaciones protegidas, ejecuta primero **POST /api/v1/auth/sign-in/email** en **Sesión**. Después verifica tu rol con **GET /api/v1/me**. Swagger usa la cookie del navegador automáticamente.',
      },
      security: [{ sessionCookie: [] }],
    })));
    mountSwagger(app, apiPrefix);
  }

  return app;
}
