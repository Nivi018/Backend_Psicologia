import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadConfig, repositoryDirectory } from '../config.js';

const env = {
  DATABASE_URL: 'postgresql://app:local-test-only@127.0.0.1:5432/app_test',
  BETTER_AUTH_SECRET: 'secret-example-not-used-by-any-service',
  BETTER_AUTH_URL: 'http://127.0.0.1:3000',
  TRUSTED_ORIGINS: 'http://127.0.0.1:5173/, http://127.0.0.1:3000',
};

describe('configuración', () => {
  it('confía en el propio origen y normaliza la lista explícita', () => {
    const config = loadConfig(env);
    expect(config.port).toBe(3000);
    expect(config.trustedOrigins).toEqual(['http://127.0.0.1:3000', 'http://127.0.0.1:5173']);
  });

  it('identifica variables inválidas u omitidas sin imprimir sus valores', () => {
    expect(() => loadConfig({
      DATABASE_URL: 'invalid-with-password',
      BETTER_AUTH_SECRET: 'example-secret',
      BETTER_AUTH_URL: 'invalid-with-url-token',
      TRUSTED_ORIGINS: '',
    })).toThrow(/^Variables de entorno obligatorias ausentes o inválidas: DATABASE_URL, BETTER_AUTH_SECRET, BETTER_AUTH_URL, TRUSTED_ORIGINS$/);
    expect(() => loadConfig({})).toThrow(/DATABASE_URL/);
  });

  it('exige HTTPS para el origen de la API y los orígenes permitidos en producción', () => {
    expect(() => loadConfig({ ...env, NODE_ENV: 'production' }))
      .toThrow(/BETTER_AUTH_URL, TRUSTED_ORIGINS/);
  });

  it('solo admite una bandeja de invitaciones local con ruta absoluta fuera del repositorio', () => {
    const outbox = join(tmpdir(), 'psicologia-private-outbox');
    expect(loadConfig({ ...env, STAFF_INVITATION_OUTBOX_DIR: outbox }).staffInvitationOutboxDir).toBe(outbox);
    expect(() => loadConfig({ ...env, STAFF_INVITATION_OUTBOX_DIR: 'outbox' }))
      .toThrow(/STAFF_INVITATION_OUTBOX_DIR/);
    expect(() => loadConfig({ ...env, STAFF_INVITATION_OUTBOX_DIR: join(repositoryDirectory, 'outbox') }))
      .toThrow(/STAFF_INVITATION_OUTBOX_DIR/);
    expect(() => loadConfig({
      ...env,
      NODE_ENV: 'production',
      BETTER_AUTH_URL: 'https://api.example.org',
      TRUSTED_ORIGINS: 'https://app.example.org',
      STAFF_INVITATION_OUTBOX_DIR: outbox,
    })).toThrow(/STAFF_INVITATION_OUTBOX_DIR/);
  });
});
