import { randomBytes, randomUUID } from 'node:crypto';
import { expect, vi } from 'vitest';
import { createApp } from '../../src/app.js';
import type { Database } from '../../src/db/index.js';
import { createAuth } from '../../src/modules/identity/auth.js';

const origin = 'https://psicologia-test.example';
const trustedOrigins = [origin];

type RequestOptions = {
  method?: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  cookie?: string;
  body?: Record<string, unknown>;
};

type Credentials = ReturnType<typeof credentials>;

export function credentials(label: string) {
  return {
    email: `${label}.${randomUUID()}@example.test`,
    password: `prueba-${randomBytes(18).toString('hex')}`,
    givenName: label,
    familyName: 'Prueba',
  };
}

export function createHttpFixture(db: Database) {
  const resetLinks: URL[] = [];
  const staffInvitations: { email: string; token: string }[] = [];
  const auth = createAuth(db, {
    secret: randomBytes(32).toString('hex'),
    baseURL: origin,
    trustedOrigins,
    sendResetPassword: async (url) => {
      resetLinks.push(new URL(url));
    },
  });
  const app = createApp({
    db,
    auth,
    trustedOrigins,
    deliverStaffInvitation: async (value) => {
      staffInvitations.push(value);
    },
  });

  async function request(path: string, options: RequestOptions = {}) {
    const { method = 'GET', cookie, body } = options;
    const headers = new Headers({ origin });
    if (cookie) {
      headers.set('cookie', cookie);
    }
    if (body !== undefined) {
      headers.set('content-type', 'application/json');
    }
    const response = await app.request(`${origin}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { response, description: `${method} ${path}` };
  }

  async function signIn(account: Credentials) {
    // Better Auth shares a ten-second sign-in window when no client IP is trusted.
    vi.setSystemTime(Date.now() + 11_000);
    const result = await request('/api/v1/auth/sign-in/email', {
      method: 'POST',
      body: { email: account.email, password: account.password },
    });
    const body = await json<Record<string, unknown>>(result, 200);
    const cookies = result.response.headers.getSetCookie();
    const session = cookies.find((value) => /^__Secure-[^=]*session_token=/.test(value));
    expect(session, 'El inicio de sesión debe emitir una cookie de sesión').toBeDefined();
    expect(session).toMatch(/;\s*HttpOnly\b/i);
    expect(session).toMatch(/;\s*Secure\b/i);
    expect(body).not.toHaveProperty('token');
    return {
      cookie: cookies.map((value) => value.split(';', 1)[0]).join('; '),
    };
  }

  return { request, signIn, resetLinks, staffInvitations };
}

type Result = { response: Response; description: string };

export async function json<T>(result: Result, status: number): Promise<T> {
  const { response, description } = result;
  expect(response.status, description).toBe(status);
  expect(response.headers.get('content-type'), description).toMatch(/^application\/json\b/);
  return response.json() as Promise<T>;
}

export async function error(result: Result, status: number, code?: string) {
  const body = await json<{ error: { code: string; message: string }; requestId: string }>(result, status);
  expect(body, result.description).toEqual({
    error: { code: code ?? expect.any(String), message: expect.any(String) },
    requestId: expect.any(String),
  });
  return body;
}
