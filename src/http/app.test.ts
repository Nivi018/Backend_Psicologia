import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../app.js';
import type { Database } from '../db/index.js';
import type { Auth } from '../modules/identity/auth.js';

const trustedOrigin = 'http://127.0.0.1:5173';
const api = '/api/v1';

function fixture() {
  const execute = vi.fn();
  const handleAuth = vi.fn();
  const db = { execute } as unknown as Database;
  const auth = { handler: handleAuth } as unknown as Auth;
  return { app: createApp({ db, auth, trustedOrigins: [trustedOrigin] }), execute, handleAuth };
}

describe('contrato HTTP de la aplicación', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'info').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('distingue salud del proceso y disponibilidad de PostgreSQL sin filtrar errores', async () => {
    const { app, execute } = fixture();
    const live = await app.request(`${api}/health/live`);
    expect(live.status).toBe(200);
    expect(execute).not.toHaveBeenCalled();

    expect((await app.request(`${api}/health/ready`)).status).toBe(200);
    execute.mockRejectedValueOnce(new Error('SELECT secreto'));

    const ready = await app.request(`${api}/health/ready`, {
      headers: { 'X-Request-Id': 'id-controlado-por-el-cliente' },
    });
    const requestId = ready.headers.get('X-Request-Id');
    expect(ready.status).toBe(503);
    expect(requestId).toMatch(/^[\da-f-]{36}$/);
    expect(await ready.json()).toEqual({
      error: { code: 'SERVICE_UNAVAILABLE', message: 'El servicio no está disponible.' },
      requestId,
    });
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining(`"requestId":"${requestId}"`));
    expect(console.error).not.toHaveBeenCalledWith(expect.stringContaining('SELECT secreto'));
  });

  it('limita CORS y exige un origen confiable para mutaciones con cookies', async () => {
    const { app } = fixture();
    app.post(`${api}/probe`, (c) => c.json({ ok: true }));

    const allowed = await app.request(`${api}/probe`, {
      method: 'POST',
      headers: { Origin: trustedOrigin, Cookie: 'session=dummy' },
    });
    expect(allowed.status).toBe(200);
    expect(allowed.headers.get('Access-Control-Allow-Origin')).toBe(trustedOrigin);
    expect(allowed.headers.get('Access-Control-Allow-Credentials')).toBe('true');

    const foreign = await app.request(`${api}/probe`, {
      method: 'POST',
      headers: { Origin: 'https://elsewhere.example', Cookie: 'session=dummy' },
    });
    expect(foreign.status).toBe(403);
    expect(foreign.headers.get('Access-Control-Allow-Origin')).toBeNull();

    const missingOrigin = await app.request(`${api}/probe`, {
      method: 'POST',
      headers: { Cookie: 'session=dummy' },
    });
    expect(missingOrigin.status).toBe(403);
  });

  it('rechaza cuerpos excesivos aunque no se informe Content-Length', async () => {
    const { app } = fixture();
    const handler = vi.fn();
    app.post(`${api}/probe`, (c) => {
      handler();
      return c.json({ ok: true });
    });

    const response = await app.request(`${api}/probe`, {
      method: 'POST',
      body: 'a'.repeat(256 * 1024 + 1),
    });
    expect(response.status).toBe(413);
    expect(handler).not.toHaveBeenCalled();
  });

  it('publica los paths de la API y omite el contenido rechazado por Zod', async () => {
    const { app } = fixture();
    const docs = await app.request(`${api}/openapi.json`);
    expect(docs.status).toBe(200);
    expect(await docs.json()).toMatchObject({
      components: {
        securitySchemes: { sessionCookie: { type: 'apiKey', in: 'cookie' } },
      },
      paths: {
        [`${api}/health/ready`]: { get: {} },
        [`${api}/patients/register`]: { post: { security: [] } },
        [`${api}/auth/sign-in/email`]: { post: { security: [] } },
        [`${api}/auth/get-session`]: { get: {} },
        [`${api}/auth/sign-out`]: { post: {} },
        [`${api}/appointments`]: {
          get: {
            parameters: expect.arrayContaining(
              ['patientId', 'clinicianId', 'rangeStart', 'rangeEnd'].map((name) => expect.objectContaining({ name })),
            ),
          },
          post: {
            requestBody: {
              content: {
                'application/json': { schema: { required: ['clinicianId', 'title', 'startsAt'] } },
              },
            },
          },
        },
        [`${api}/records`]: { get: {} },
      },
    });

    const response = await app.request(`${api}/patients/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'contenido-invalido-privado' }),
    });
    expect(response.status).toBe(422);
    expect(await response.json()).toEqual({
      error: { code: 'VALIDATION_ERROR', message: 'Los datos de la solicitud no son válidos.' },
      requestId: response.headers.get('X-Request-Id'),
    });
  });

  it('sirve Swagger UI con recursos locales y la deshabilita en producción', async () => {
    const { app } = fixture();
    const page = await app.request(`${api}/docs`);
    expect(page.status).toBe(200);
    expect(await page.text()).toContain(`${api}/docs/swagger-ui-bundle.js`);
    const init = await app.request(`${api}/docs/init.js`);
    expect(await init.text()).toContain(`url: "${api}/openapi.json"`);
    expect((await app.request(`${api}/docs/swagger-ui-bundle.js`)).status).toBe(200);
    expect((await app.request(`${api}/docs/swagger-ui.css`)).status).toBe(200);

    vi.stubEnv('NODE_ENV', 'production');
    try {
      const production = fixture().app;
      expect((await production.request(`${api}/docs`)).status).toBe(404);
      expect((await production.request(`${api}/openapi.json`)).status).toBe(404);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('preserva las respuestas nativas de autenticación y oculta sus fallos internos', async () => {
    const { app, handleAuth } = fixture();
    const path = `${api}/auth/get-session`;
    handleAuth.mockResolvedValueOnce(Response.json({ session: null }));
    expect(await (await app.request(path)).json()).toEqual({ session: null });

    handleAuth.mockResolvedValueOnce(new Response('detalle interno', {
      status: 500,
      headers: { 'Content-Length': '15' },
    }));
    const failed = await app.request(path);
    expect(failed.status).toBe(500);
    expect(failed.headers.get('Content-Length')).toBeNull();
    expect(await failed.json()).toEqual({
      error: { code: 'INTERNAL_ERROR', message: 'Ocurrió un error interno.' },
      requestId: failed.headers.get('X-Request-Id'),
    });
  });

  it('devuelve un error uniforme cuando OpenAPI rechaza el tipo de contenido', async () => {
    const { app } = fixture();
    const response = await app.request(`${api}/appointments`, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain' },
      body: 'dato privado',
    });
    expect(response.status).toBe(415);
    expect(await response.json()).toEqual({
      error: { code: 'UNSUPPORTED_MEDIA_TYPE', message: 'El tipo de contenido no es compatible.' },
      requestId: response.headers.get('X-Request-Id'),
    });
  });
});
