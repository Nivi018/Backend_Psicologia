import { isAbsolute, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

export const repositoryDirectory = fileURLToPath(new URL('..', import.meta.url));

export function isOutsideRepository(path: string, repository = repositoryDirectory) {
  const location = relative(repository, path);
  return location === '..' || location.startsWith(`..${sep}`) || isAbsolute(location);
}

const httpOrigin = z.url({ protocol: /^https?$/ })
  .transform((value) => new URL(value))
  .refine((url) => !url.username && !url.password && url.href === `${url.origin}/`)
  .transform((url) => url.origin);
const localOutbox = z.string().refine((path) => isAbsolute(path) && isOutsideRepository(path)).optional();

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.string().regex(/^\d+$/).default('3000').transform(Number)
    .pipe(z.number().int().min(1).max(65535)),
  DATABASE_URL: z.url({ protocol: /^postgres(?:ql)?$/ }).pipe(z.string().refine((value) => {
    const url = new URL(value);
    return Boolean(url.hostname && url.pathname.length > 1);
  })),
  BETTER_AUTH_SECRET: z.string().refine((value) => value.trim().length >= 32),
  BETTER_AUTH_URL: httpOrigin,
  TRUSTED_ORIGINS: z.string().min(1).transform((value) => value.split(',').map((origin) => origin.trim()))
    .pipe(z.array(httpOrigin)),
  PASSWORD_RESET_OUTBOX_DIR: localOutbox,
  STAFF_INVITATION_OUTBOX_DIR: localOutbox,
}).superRefine((env, ctx) => {
  if (env.NODE_ENV === 'production') {
    if (!env.BETTER_AUTH_URL.startsWith('https://')) {
      ctx.addIssue({ code: 'custom', path: ['BETTER_AUTH_URL'], message: 'HTTPS required' });
    }
    if (env.TRUSTED_ORIGINS.some((origin) => !origin.startsWith('https://'))) {
      ctx.addIssue({ code: 'custom', path: ['TRUSTED_ORIGINS'], message: 'HTTPS required' });
    }
    if (env.PASSWORD_RESET_OUTBOX_DIR) {
      ctx.addIssue({ code: 'custom', path: ['PASSWORD_RESET_OUTBOX_DIR'], message: 'Local use only' });
    }
    if (env.STAFF_INVITATION_OUTBOX_DIR) {
      ctx.addIssue({ code: 'custom', path: ['STAFF_INVITATION_OUTBOX_DIR'], message: 'Local use only' });
    }
  }
});

export function loadConfig(env: NodeJS.ProcessEnv = process.env) {
  const result = envSchema.safeParse(env);

  if (!result.success) {
    const variables = [...new Set(result.error.issues.map(({ path }) => path[0]))];
    throw new Error(`Variables de entorno obligatorias ausentes o inválidas: ${variables.join(', ')}`);
  }

  return {
    port: result.data.PORT,
    databaseUrl: result.data.DATABASE_URL,
    authSecret: result.data.BETTER_AUTH_SECRET,
    authBaseURL: result.data.BETTER_AUTH_URL,
    trustedOrigins: [...new Set([result.data.BETTER_AUTH_URL, ...result.data.TRUSTED_ORIGINS])],
    resetOutboxDir: result.data.PASSWORD_RESET_OUTBOX_DIR,
    staffInvitationOutboxDir: result.data.STAFF_INVITATION_OUTBOX_DIR,
  };
}
