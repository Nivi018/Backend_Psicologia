import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import type { MiddlewareHandler } from 'hono';
import { errorResponse } from './errors.js';

declare module 'hono' {
  interface ContextVariableMap {
    requestId: string;
  }
}

const methods = new Set(['GET', 'HEAD', 'OPTIONS', 'POST', 'PUT', 'PATCH', 'DELETE']);
const safeMethods = new Set(['GET', 'HEAD', 'OPTIONS']);

export const trackRequest: MiddlewareHandler = async (c, next) => {
  const requestId = randomUUID();
  const started = performance.now();
  c.set('requestId', requestId);
  c.header('X-Request-Id', requestId);
  c.header('Cache-Control', 'no-store');

  await next();

  const status = c.res.status;
  const log = status >= 500 ? console.error : console.info;
  log(JSON.stringify({
    event: 'http.request',
    requestId,
    method: methods.has(c.req.method) ? c.req.method : 'OTHER',
    status,
    durationMs: Math.round(performance.now() - started),
  }));
};

export function checkOrigin(trustedOrigins: ReadonlySet<string>): MiddlewareHandler {
  return async (c, next) => {
    if (!safeMethods.has(c.req.method)) {
      const origin = c.req.header('Origin');
      const valid = origin === undefined
        ? !c.req.header('Cookie') && c.req.header('Sec-Fetch-Site') !== 'cross-site'
        : trustedOrigins.has(origin);

      if (!valid) {
        return errorResponse(c, 403);
      }
    }

    await next();
  };
}
