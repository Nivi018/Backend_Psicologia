import { and, eq } from "drizzle-orm";
import { createDatabase } from "../../db/index.js";
import { account, profiles, user } from "../../db/schema.js";
import { AccountConflict, credentials, hashPassword, insertCredentialAccount } from "./accounts.js";

const email = "estudiante.demo@psicologia.test";
const controlNumber = "DEMO-ESTUDIANTE";

async function seedPatient() {
  const { NODE_ENV, DATABASE_URL, DEMO_PATIENT_PASSWORD } = process.env;
  const url = URL.parse(DATABASE_URL ?? "");
  if (
    NODE_ENV !== "development" || !url || !["postgres:", "postgresql:"].includes(url.protocol)
    || url.hostname !== "127.0.0.1" || url.pathname !== "/psicologia_dev" || url.search || url.hash
  ) {
    console.error("El seed requiere NODE_ENV=development y PostgreSQL local en la base psicologia_dev.");
    process.exitCode = 1;
    return;
  }

  const input = credentials.safeParse({
    email,
    password: DEMO_PATIENT_PASSWORD,
    givenName: "Estudiante",
    familyName: "Demostración",
  });
  if (!input.success) {
    console.error("Configura DEMO_PATIENT_PASSWORD con una contraseña de 12 a 128 caracteres.");
    process.exitCode = 1;
    return;
  }

  const { db, pool } = createDatabase(url.href);
  try {
    const passwordHash = await hashPassword(input.data.password);
    try {
      await db.transaction((tx) => insertCredentialAccount(tx, input.data, passwordHash, "patient", { controlNumber }));
      console.info(`Paciente de prueba creado: ${email}`);
    } catch (error) {
      if (!(error instanceof AccountConflict)) throw error;
      const [existing] = await db.select({ id: user.id }).from(user)
        .innerJoin(profiles, eq(profiles.id, user.id))
        .innerJoin(account, and(eq(account.userId, user.id), eq(account.providerId, "credential")))
        .where(and(eq(user.email, email), eq(profiles.controlNumber, controlNumber), eq(profiles.role, "patient")))
        .limit(1);
      if (!existing) {
        console.error("Hay un conflicto con el correo o número de control de demostración.");
        process.exitCode = 1;
        return;
      }
      console.info(`El paciente de prueba ya existe: ${email}. Conserva su contraseña anterior.`);
    }
  } finally {
    await pool.end();
  }
}

seedPatient().catch(() => {
  console.error("No se pudo crear el paciente de prueba. Comprueba la conexión y las migraciones.");
  process.exitCode = 1;
});
