import { z } from "zod";
import { createDatabase } from "../../db/index.js";
import { createCredentialAccount, credentials } from "./accounts.js";

async function main() {
  const databaseUrl = z.url({ protocol: /^postgres(?:ql)?$/ }).safeParse(process.env.DATABASE_URL);
  const admin = credentials.safeParse({
    email: process.env.ADMIN_EMAIL,
    password: process.env.ADMIN_PASSWORD,
    givenName: process.env.ADMIN_GIVEN_NAME,
    familyName: process.env.ADMIN_FAMILY_NAME,
  });
  if (!databaseUrl.success || !admin.success) {
    console.error("Configura DATABASE_URL, ADMIN_EMAIL, ADMIN_PASSWORD, ADMIN_GIVEN_NAME y ADMIN_FAMILY_NAME.");
    process.exitCode = 1;
    return;
  }

  const { db, pool } = createDatabase(databaseUrl.data);
  try {
    const account = await createCredentialAccount(db, admin.data, "admin");
    if (account) {
      console.log("Cuenta de administrador creada.");
    } else {
      console.error("No se creó la cuenta de administrador: ya existe una cuenta con esos datos.");
      process.exitCode = 1;
    }
  } finally {
    await pool.end();
  }
}

main().catch(() => {
  console.error("No se pudo crear la cuenta de administrador.");
  process.exitCode = 1;
});
