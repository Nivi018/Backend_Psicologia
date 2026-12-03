# Backend Psicología

API local para cuentas de pacientes y personal, asignaciones clínicas, citas y expedientes. El contrato nuevo vive en `/api/v1`. Consulta el [plan](PLAN.md) y el [mapa de transición desde Express](docs/transicion.md).

## Requisitos

- Node.js 24 LTS y npm.
- PostgreSQL 18 local con el cliente `psql`. En Windows, si no está en `PATH`, usa `C:\Program Files\PostgreSQL\18\bin\psql.exe`.
- Una base de desarrollo y otra dedicada a pruebas. Usa datos ficticios.

## Arranque en desarrollo

1. Instala con `npm ci` y copia `.env.example` a `.env`.
2. Conéctate a PostgreSQL con una cuenta que pueda crear roles y bases. Crea un rol de migraciones y otro para la aplicación:

   ```sql
   CREATE ROLE psicologia_migrator LOGIN;
   CREATE ROLE psicologia_app LOGIN;
   CREATE DATABASE psicologia_dev OWNER psicologia_migrator;
   ```

   En `psql`, usa `\password psicologia_migrator` y `\password psicologia_app` para asignar contraseñas distintas. Ajusta las dos URLs de `.env` con esas cuentas y el puerto local. Si la contraseña contiene caracteres reservados de URL, codifícalos.
3. Genera `BETTER_AUTH_SECRET` con `node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))"` en una terminal privada y guárdalo solo en `.env`.
4. Aplica las migraciones con `npm run db:migrate`. Luego concede los permisos de ejecución conectándote **como migrador** a la base de desarrollo. `psql` pedirá su contraseña:

   ```sh
   psql -X -h 127.0.0.1 -U psicologia_migrator -d psicologia_dev -v app_role=psicologia_app -f scripts/postgres-grants.sql
   ```

5. Define `ADMIN_EMAIL`, `ADMIN_GIVEN_NAME`, `ADMIN_FAMILY_NAME` y `ADMIN_PASSWORD` en el entorno del proceso. Ejecuta `npm run admin:create`, retira esas variables y ejecuta `npm run dev`. La contraseña debe tener al menos 12 caracteres; no la guardes en el repositorio ni en el historial de comandos.

La API escucha localmente en `http://127.0.0.1:3000`. Consulta `/api/v1/health/live` para comprobar el proceso y `/api/v1/health/ready` para comprobar PostgreSQL. Para compilar y arrancar el resultado, usa `npm run build` y `npm start`.

### Probar desde Swagger UI

1. Abre [Swagger UI](http://127.0.0.1:3000/api/v1/docs). La interfaz y el [contrato OpenAPI](http://127.0.0.1:3000/api/v1/openapi.json) están disponibles en entornos no productivos.
2. En **Sesión**, abre `POST /api/v1/auth/sign-in/email`, pulsa **Try it out**, introduce el correo y la contraseña y pulsa **Execute**.
3. Ejecuta `GET /api/v1/me` para comprobar el rol. El navegador guarda y envía la cookie automáticamente; no hace falta usar **Authorize**. Usa `127.0.0.1` tanto para el login como para el resto de las pruebas.
4. Como administrador, prueba `GET /api/v1/admin/patients` y `GET /api/v1/admin/staff`. Para cambiar de rol, ejecuta `POST /api/v1/auth/sign-out` e inicia sesión con la otra cuenta.

## Acceso y flujos

- **Administrador:** inicia sesión, emite invitaciones de un solo uso para pacientes y personal clínico y gestiona las asignaciones. La API administrativa no le entrega el token de las invitaciones clínicas.
- **Paciente:** canjea la invitación vinculada al correo y número de control, inicia sesión y solicita citas con sus profesionales asignados. Puede consultar sus propias citas.
- **Profesional:** activa su cuenta eligiendo su contraseña, confirma, reprograma o cancela sus citas y accede a expedientes de pacientes asignados. Revocar una asignación retira el acceso clínico y cancela las citas activas de ese par que no hayan terminado.

Para probar recuperación de contraseña y la entrega de invitaciones clínicas, configura `PASSWORD_RESET_OUTBOX_DIR` y `STAFF_INVITATION_OUTBOX_DIR` como directorios locales existentes, privados y fuera del repositorio. Solo el operador local de confianza debe tener acceso. Los enlaces y los tokens se escriben ahí para las pruebas sin enviar correos externos; trátalos como credenciales temporales.

## Verificación

```sh
npm run typecheck
npm run lint
npm test
npm run build
npm audit
```

Configura `TEST_DATABASE_URL` en el entorno para ejecutar las pruebas de integración. Debe apuntar a una base de mantenimiento dedicada, con un rol de pruebas con permiso `CREATEDB`: la suite crea, usa y elimina una base temporal con nombre único. Sin esa variable se ejecutan las pruebas que no requieren PostgreSQL. No uses credenciales de desarrollo ni una base con datos reales. La API y las pruebas no necesitan Supabase ni Fly.io.
