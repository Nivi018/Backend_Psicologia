import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { Pool } from 'pg';
import { createDatabase } from '../../src/db/index.js';

export const migrationsFolder = fileURLToPath(new URL('../../drizzle/', import.meta.url));

/**
 * The configured database is only used to open a maintenance connection.
 * All application traffic and migrations go to a new database for this run.
 */
export async function createTestDatabase(value: string | undefined, initialMigrationsFolder = migrationsFolder) {
  if (!value) {
    throw new Error('Configura TEST_DATABASE_URL para ejecutar las pruebas con PostgreSQL.');
  }

  let maintenanceUrl: URL;
  try {
    maintenanceUrl = new URL(value);
  } catch {
    throw new Error('TEST_DATABASE_URL debe ser una URL PostgreSQL válida.');
  }
  if (
    !['postgres:', 'postgresql:'].includes(maintenanceUrl.protocol) ||
    !maintenanceUrl.hostname ||
    !maintenanceUrl.username ||
    maintenanceUrl.pathname.length <= 1 ||
    maintenanceUrl.searchParams.has('database') ||
    maintenanceUrl.searchParams.has('dbname')
  ) {
    throw new Error('TEST_DATABASE_URL debe indicar servidor, usuario y base PostgreSQL de mantenimiento.');
  }

  const databaseName = `psicologia_test_${randomUUID().replaceAll('-', '')}`;
  const maintenance = new Pool({
    connectionString: maintenanceUrl.toString(),
    connectionTimeoutMillis: 5_000,
  });
  let created = false;
  let database: ReturnType<typeof createDatabase> | undefined;
  async function close() {
    try {
      await database?.pool.end();
    } finally {
      try {
        if (created) {
          await maintenance.query(`DROP DATABASE "${databaseName}"`);
        }
      } finally {
        await maintenance.end();
      }
    }
  }

  try {
    await maintenance.query(`CREATE DATABASE "${databaseName}" TEMPLATE template0`);
    created = true;
    const applicationUrl = new URL(maintenanceUrl);
    applicationUrl.pathname = `/${databaseName}`;
    database = createDatabase(applicationUrl.toString());
    const result = await database.pool.query<{ name: string }>(
      'SELECT current_database() AS name',
    );
    if (result.rows[0]?.name !== databaseName) {
      throw new Error('La conexión de la aplicación no apunta a la base temporal.');
    }
    await migrate(database.db, { migrationsFolder: initialMigrationsFolder });
    return { ...database, url: applicationUrl, close };
  } catch (error) {
    try {
      await close();
    } catch (cleanupError) {
      throw new AggregateError(
        [error, cleanupError],
        `Falló la preparación o limpieza de la base temporal ${databaseName}.`,
        { cause: cleanupError },
      );
    }
    throw new Error(
      'No se pudo preparar PostgreSQL para la integración. Verifica TEST_DATABASE_URL, el permiso CREATEDB y las migraciones.',
      { cause: error },
    );
  }
}
