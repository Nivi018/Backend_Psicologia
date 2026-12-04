# Backend Psicología

API REST para gestionar cuentas de pacientes y personal, asignaciones clínicas, citas y expedientes psicológicos. Está desarrollada con Node.js, TypeScript, Hono, Better Auth, Drizzle y PostgreSQL. La API se ejecuta localmente y se puede probar desde Swagger UI, sin frontend.

## Qué puedes hacer

| Perfil | Funciones |
| --- | --- |
| Administrador técnico | Emitir invitaciones de un solo uso, consultar cuentas y gestionar asignaciones clínicas. No tiene acceso al contenido de los expedientes. |
| Paciente | Activar su cuenta, consultar sus citas y solicitar citas con profesionales que tenga asignados. |
| Profesional clínico | Activar su cuenta, confirmar, reprogramar y cancelar sus citas, y gestionar expedientes de pacientes con asignación vigente. |

PostgreSQL evita reservas solapadas para el mismo profesional o paciente. Los expedientes tienen historial de cambios y auditoría de acceso. Revocar una asignación retira el acceso clínico y cancela las citas solicitadas o confirmadas de ese par que aún no hayan terminado.

La primera asignación de un paciente sin expedientes abre un expediente inicial. Los expedientes existentes, incluso archivados, cuentan; el profesional todavía puede crear expedientes adicionales. La respuesta administrativa solo contiene la asignación.

## Requisitos

- Node.js 24 LTS y npm.
- PostgreSQL 18 local con el cliente `psql`. En Windows, si no está en `PATH`, usa `C:\Program Files\PostgreSQL\18\bin\psql.exe`.
- Una base de desarrollo. Para las pruebas de integración necesitas, además, una base de mantenimiento dedicada. Usa datos ficticios.

## Arranque en desarrollo

1. Clona el repositorio desde `main`, instala las dependencias y copia [`.env.example`](.env.example) a `.env`:

   ```sh
   git clone --branch main https://github.com/Nivi018/Backend_Psicologia.git
   cd Backend_Psicologia
   npm ci
   ```

   En PowerShell, usa `Copy-Item .env.example .env`; en una terminal Bash, usa `cp .env.example .env`.
2. Conéctate a PostgreSQL con una cuenta que pueda crear roles y bases. Crea un rol de migraciones y otro para la aplicación:

   ```sql
   CREATE ROLE psicologia_migrator LOGIN;
   CREATE ROLE psicologia_app LOGIN;
   CREATE DATABASE psicologia_dev OWNER psicologia_migrator;
   ```

   En `psql`, usa `\password psicologia_migrator` y `\password psicologia_app` para asignar contraseñas distintas. Ajusta `DATABASE_URL` para el rol de la API y `DATABASE_MIGRATION_URL` para el migrador. Usa el puerto de tu instancia local (por defecto, `5432`). Si la contraseña contiene caracteres reservados de URL, codifícalos.
3. Genera `BETTER_AUTH_SECRET` con `node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))"` en una terminal privada y guárdalo solo en `.env`.
4. Aplica las migraciones con `npm run db:migrate`. Luego concede los permisos de ejecución conectándote **como migrador** a la base de desarrollo. `psql` pedirá su contraseña:

   ```sh
   psql -X -h 127.0.0.1 -U psicologia_migrator -d psicologia_dev -v app_role=psicologia_app -f scripts/postgres-grants.sql
   ```

5. Define `ADMIN_EMAIL`, `ADMIN_GIVEN_NAME`, `ADMIN_FAMILY_NAME` y `ADMIN_PASSWORD` en el entorno del proceso. Ejecuta `npm run admin:create` y retira esas variables. La contraseña debe tener al menos 12 caracteres; no la guardes en el repositorio ni en el historial de comandos.
6. Ejecuta `npm run dev`. Para arrancar el código compilado, usa `npm run build` y `npm start`.

Al actualizar una instalación existente a la migración `0003`, detén la API antes de migrar. Se conserva la numeración de las citas existentes y se abre un expediente inicial para cada paciente con asignación vigente y sin expedientes. La auditoría de la migración identifica la asignación de origen y no atribuye la apertura al administrador que la creó.

### Configuración

| Variable | Uso |
| --- | --- |
| `DATABASE_URL` | Conexión con los permisos limitados de la aplicación. |
| `DATABASE_MIGRATION_URL` | Conexión con el propietario del esquema, para `npm run db:migrate`. |
| `BETTER_AUTH_SECRET` | Secreto de sesión de al menos 32 caracteres. |
| `BETTER_AUTH_URL` | Origen de la API, por defecto en el ejemplo `http://127.0.0.1:3000`. |
| `TRUSTED_ORIGINS` | Orígenes autorizados separados por comas. Usa el origen local de Swagger y agrega el del frontend si corresponde. |
| `PORT`, `NODE_ENV` | Puerto de escucha y modo de ejecución. Para trabajar en local, usa `development`. |
| `PASSWORD_RESET_OUTBOX_DIR` | Directorio privado para enlaces de recuperación. |
| `STAFF_INVITATION_OUTBOX_DIR` | Directorio privado para invitaciones del personal clínico. |
| `TEST_DATABASE_URL` | Conexión de mantenimiento para pruebas de integración. |

Las dos bandejas locales deben ser rutas absolutas a directorios existentes, privados y fuera del repositorio. La API entrega allí los enlaces o tokens de prueba, sin enviar correo externo. El alta de personal desde la API necesita que su bandeja esté configurada.

### Escenario completo de demostración

Ejecuta `npm run seed:demo` después de aplicar las migraciones. El comando usa `DATABASE_MIGRATION_URL` para restaurar el escenario y exige que `DATABASE_URL` y `DATABASE_MIGRATION_URL` apunten a la misma base `127.0.0.1/psicologia_dev`, con `NODE_ENV=development`. **Rechaza otras bases y otros hosts.** No lo uses contra datos institucionales o de producción. `npm run seed:patient` se conserva como alias por compatibilidad y ejecuta el mismo escenario.

El seed es transaccional e idempotente: recrea únicamente las cuentas `seed.*@psicologia.test`, sus relaciones y los registros identificados como propiedad de ese escenario. Mantiene intactas las cuentas demo preexistentes y los demás datos. Si activas una de las dos invitaciones seed, la próxima ejecución vuelve a dejarla pendiente.

La salida del comando muestra cada correo con su contraseña individual, además de los códigos de invitación pendientes. Las contraseñas son únicas por cuenta, estables entre ejecuciones y están definidas en el seed; no se guardan en archivos `.txt`.

| Rol | Usuario | Contraseña local |
| --- | --- | --- |
| Administración | `seed.admin@psicologia.test` | `SeedAdmin-2026!Local` |
| Profesional | `seed.profesional.ana@psicologia.test` | `SeedAna-Clinica-2026!` |
| Profesional | `seed.profesional.luis@psicologia.test` | `SeedLuis-Clinica-2026!` |
| Estudiante | `seed.estudiante.ana@psicologia.test` | `SeedAna-Estudiante-2026!` |
| Estudiante | `seed.estudiante.bruno@psicologia.test` | `SeedBruno-Estudiante-2026!` |
| Estudiante | `seed.estudiante.sin-asignacion@psicologia.test` | `SeedSofia-SinAsignacion-2026!` |

El escenario incluye asignaciones vigentes y revocadas, los tres estados de cita, dos profesionales para un paciente, un paciente sin asignación, expedientes con historial/archivo y auditoría, además de invitaciones pendientes para activar un paciente y un profesional. Los códigos de invitación se muestran al ejecutar el seed.

## Probar desde Swagger UI

1. Abre [Swagger UI](http://127.0.0.1:3000/api/v1/docs). También puedes consultar el [contrato OpenAPI](http://127.0.0.1:3000/api/v1/openapi.json), la [salud del proceso](http://127.0.0.1:3000/api/v1/health/live) y la [conexión a PostgreSQL](http://127.0.0.1:3000/api/v1/health/ready). Swagger y OpenAPI están disponibles en entornos no productivos.
2. En **Sesión**, abre `POST /api/v1/auth/sign-in/email`, pulsa **Try it out**, introduce el correo y la contraseña y pulsa **Execute**.
3. Ejecuta `GET /api/v1/me` para comprobar el rol. El navegador guarda y envía la cookie automáticamente; no hace falta usar **Authorize**. Usa `127.0.0.1` tanto para el login como para el resto de las pruebas.
4. Como administrador, prueba `GET /api/v1/admin/patients` y `GET /api/v1/admin/staff`. Para cambiar de rol, ejecuta `POST /api/v1/auth/sign-out` e inicia sesión con la otra cuenta.

### Recorrido con datos ficticios

Todas las rutas de este recorrido llevan el prefijo `/api/v1`.

1. Como administrador, usa `POST /admin/patient-invitations` con `email` y `controlNumber`. El paciente usa el token en `POST /patients/register`, en el campo `invitationToken`.
2. Usa `POST /admin/staff` con el correo del profesional. Su token se entrega en la bandeja privada y se canjea con `POST /staff/register`. El profesional elige su propia contraseña.
3. Consulta los IDs en los listados administrativos y crea la asignación con `POST /admin/assignments`, indicando `patientId` y `clinicianId`.
4. Inicia sesión como paciente y solicita una cita futura con `POST /appointments`, enviando `clinicianId`, `title` y `startsAt` con zona horaria. La cita dura 60 minutos y su `sessionNumber` es `null` hasta que el profesional la confirma con `POST /appointments/{id}/confirm`. El número asignado no se puede editar.
5. Como profesional, consulta el expediente inicial con `GET /records?patientId=…`. Para consultar tus propias citas de ese paciente, usa `GET /appointments?patientId=…`. El listado de citas permite también `clinicianId` y límites ISO opcionales `rangeStart` / `rangeEnd`; incluye las citas que solapan el rango.
6. Vuelve a la sesión de administrador y revoca la asignación con `POST /admin/assignments/{id}/revoke`. Comprueba que la cita todavía no terminada aparece cancelada y que el profesional ya no tiene acceso al expediente.

## Verificación

```sh
npm run typecheck
npm run lint
npm test
npm run build
npm audit
```

Para incluir la integración, ejecuta `npm test` con `TEST_DATABASE_URL` en el entorno. Si la variable está guardada en `.env`, ejecuta `node --env-file=.env node_modules/vitest/vitest.mjs run`. La URL debe apuntar a una base de mantenimiento dedicada, con un rol de pruebas con permiso `CREATEDB`: la suite crea y elimina su propia base temporal. Sin esa variable solo se ejecutan las pruebas que no requieren PostgreSQL.

## Estructura y flujo de trabajo

- [`src/modules/`](src/modules): identidad, agenda, expedientes y auditoría.
- [`src/db/`](src/db) y [`drizzle/`](drizzle): esquema de PostgreSQL y migraciones versionadas.
- [`tests/integration/`](tests/integration): recorridos HTTP con PostgreSQL.

Los cambios entran por PR a `develop`; las versiones validadas se promueven por PR de `develop` a `main`, la rama predeterminada y protegida. `main` contiene la versión actual de la API y no tiene un despliegue configurado.

La [versión anterior `v1-legacy`](https://github.com/Nivi018/Backend_Psicologia/tree/v1-legacy) conserva el código y la configuración de despliegue de la antigua rama `master`. El [plan del refactor](PLAN.md) y la [guía de transición para el frontend](docs/transicion.md) están disponibles como documentación histórica y de integración.
