import { randomUUID } from 'node:crypto';
import { realpath, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { getRequestListener } from '@hono/node-server';
import { createApp } from './app.js';
import { isOutsideRepository, loadConfig, repositoryDirectory } from './config.js';
import { createDatabase } from './db/index.js';
import { createAuth } from './modules/identity/auth.js';

const hostname = '127.0.0.1';

async function writePrivateOutbox(directory: string, message: string, event: string) {
  try {
    const [destination, repository] = await Promise.all([realpath(directory), realpath(repositoryDirectory)]);
    if (!isOutsideRepository(destination, repository)) {
      throw new Error('La bandeja local debe estar fuera del repositorio.');
    }

    await writeFile(join(destination, `${randomUUID()}.txt`), `${message}\n`, { mode: 0o600, flag: 'wx' });
  } catch {
    console.error(JSON.stringify({ event }));
    throw new Error('No se pudo entregar el mensaje en el canal local.');
  }
}

function start() {
  let config: ReturnType<typeof loadConfig>;

  try {
    config = loadConfig();
  } catch (error: unknown) {
    console.error(JSON.stringify({
      event: 'server.invalid_config',
      message: error instanceof Error ? error.message : 'Configuración inválida.',
    }));
    process.exitCode = 1;
    return;
  }

  const { db, pool } = createDatabase(config.databaseUrl);
  pool.on('error', () => console.error(JSON.stringify({ event: 'database.pool_error' })));

  const auth = createAuth(db, {
    secret: config.authSecret,
    baseURL: config.authBaseURL,
    trustedOrigins: config.trustedOrigins,
    async sendResetPassword(url) {
      if (!config.resetOutboxDir) {
        console.error(JSON.stringify({ event: 'auth.reset_outbox_unconfigured' }));
        throw new Error('El canal local de recuperación no está configurado.');
      }

      await writePrivateOutbox(config.resetOutboxDir, url, 'auth.reset_outbox_error');
    },
  });
  const staffInvitationOutboxDir = config.staffInvitationOutboxDir;
  const app = createApp({
    db,
    auth,
    trustedOrigins: config.trustedOrigins,
    deliverStaffInvitation: staffInvitationOutboxDir
      ? (invitation) => writePrivateOutbox(staffInvitationOutboxDir, JSON.stringify(invitation), 'auth.staff_invitation_outbox_error')
      : undefined,
  });
  const server = createServer(
    { headersTimeout: 10_000, requestTimeout: 30_000 },
    getRequestListener(app.fetch),
  );

  const closePool = () => pool.end().catch(() => {
    console.error(JSON.stringify({ event: 'database.pool_close_error' }));
    process.exitCode = 1;
  });

  server.once('error', () => {
    console.error(JSON.stringify({ event: 'server.listen_error', port: config.port }));
    process.exitCode = 1;
    void closePool();
  });

  const stop = () => {
    if (!server.listening) return;

    const deadline = setTimeout(() => server.closeAllConnections(), 10_000);
    deadline.unref();
    server.close(() => {
      clearTimeout(deadline);
      void closePool();
    });
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);

  server.listen(config.port, hostname, () => {
    console.info(JSON.stringify({ event: 'server.listening', hostname, port: config.port }));
  });
}

try {
  start();
} catch {
  console.error(JSON.stringify({ event: 'server.startup_error' }));
  process.exitCode = 1;
}
