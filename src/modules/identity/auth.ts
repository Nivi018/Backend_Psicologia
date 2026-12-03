import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import type { Database } from "../../db/index.js";
import { account, session, user, verification } from "../../db/schema.js";

export const AUTH_BASE_PATH = "/api/v1/auth";
export const MIN_PASSWORD_LENGTH = 12;
export const MAX_PASSWORD_LENGTH = 128;

type AuthOptions = {
  secret: string;
  baseURL: string;
  trustedOrigins: string[];
  sendResetPassword: (url: string) => Promise<void>;
};

export function createAuth(db: Database, options: AuthOptions) {
  const baseURL = new URL(options.baseURL).origin;
  const rateBuckets = new Map<string, { count: number; expiresAt: number }>();

  return betterAuth({
    database: drizzleAdapter(db, {
      provider: "pg",
      schema: { user, session, account, verification },
      transaction: true,
    }),
    secret: options.secret,
    baseURL,
    basePath: AUTH_BASE_PATH,
    trustedOrigins: options.trustedOrigins,
    disabledPaths: ["/sign-up/email", "/list-sessions", "/revoke-session"],
    emailAndPassword: {
      enabled: true,
      disableSignUp: true,
      minPasswordLength: MIN_PASSWORD_LENGTH,
      maxPasswordLength: MAX_PASSWORD_LENGTH,
      revokeSessionsOnPasswordReset: true,
      sendResetPassword: ({ url }) => options.sendResetPassword(url),
    },
    session: { cookieCache: { enabled: false } },
    advanced: {
      useSecureCookies: baseURL.startsWith("https:"),
      // No reverse proxy is configured here; ignore caller-supplied IP headers.
      ipAddress: { ipAddressHeaders: [] },
      // Delivery errors must not change the response for a known address.
      backgroundTasks: { handler: (task) => void task.catch(() => undefined) },
    },
    rateLimit: {
      enabled: true,
      customRules: { "/sign-in/email": { window: 10, max: 10 }, "/reset-password": { window: 60, max: 5 } },
      customStorage: {
        async consume(key, { window, max }) {
          // The HTTP allowlist has fixed paths except for the reset link token.
          // Share its bucket across all tokens so its cardinality is also fixed.
          const bucketKey = key.includes("|/reset-password/") ? "reset-link" : key;
          const now = Date.now();
          const bucket = rateBuckets.get(bucketKey);
          if (!bucket || now >= bucket.expiresAt) {
            rateBuckets.set(bucketKey, { count: 1, expiresAt: now + window * 1_000 });
            return { allowed: true, retryAfter: null };
          }
          if (bucket.count >= max) {
            return { allowed: false, retryAfter: Math.ceil((bucket.expiresAt - now) / 1_000) };
          }
          bucket.count += 1;
          return { allowed: true, retryAfter: null };
        },
      },
    },
    logger: { disabled: true },
  });
}

export type Auth = ReturnType<typeof createAuth>;
