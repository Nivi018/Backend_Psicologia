import { createDatabase } from "../../db/index.js";
import {
  DEMO_ACCOUNTS, DEMO_PENDING_INVITATIONS, getDemoSeedDatabaseUrl, seedDemoData,
} from "./seed-demo.js";

async function main() {
  let databaseUrl: string;
  try {
    databaseUrl = getDemoSeedDatabaseUrl(
      process.env.NODE_ENV, process.env.DATABASE_URL, process.env.DATABASE_MIGRATION_URL,
    );
  } catch (error) {
    console.error(error instanceof Error ? error.message : "La base no está autorizada para el seed.");
    process.exitCode = 1;
    return;
  }

  const { db, pool } = createDatabase(databaseUrl);
  try {
    const counts = await seedDemoData(db);
    console.info("Datos demo restaurados:", counts);
    console.info("Credenciales individuales (solo para desarrollo local):");
    for (const [role, account] of Object.entries(DEMO_ACCOUNTS)) {
      console.info(`  ${role}: ${account.email} | ${account.password}`);
    }
    console.info("Códigos para las invitaciones pendientes:");
    console.info(`  Paciente (${DEMO_PENDING_INVITATIONS.patient.email}): ${DEMO_PENDING_INVITATIONS.patient.token}`);
    console.info(`  Profesional (${DEMO_PENDING_INVITATIONS.staff.email}): ${DEMO_PENDING_INVITATIONS.staff.token}`);
  } finally {
    await pool.end();
  }
}

main().catch(() => {
  console.error("No se pudo restaurar el escenario demo. Comprueba PostgreSQL y las migraciones locales.");
  process.exitCode = 1;
});
