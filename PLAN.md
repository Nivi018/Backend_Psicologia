# Plan integral de refactorización — Backend Psicología

## Meta y alcance

Construir en `refactor/api-psiologia` una API que cubra cuentas de pacientes y personal, administración, agenda y expedientes. El refactor termina cuando esos flujos funcionan de punta a punta en PostgreSQL local y las pruebas demuestran que cada persona solo puede acceder a los datos que le corresponden.

La entrega es una API modular en `/api/v1`. Se documentará la adaptación del frontend al contrato nuevo. En esta entrega no se modifica el frontend, no se despliega, no se conecta a Supabase ni se importan expedientes reales. `master` y `flyio-new-files` quedan intactas.

## Stack acordado

| Capa | Tecnología |
| --- | --- |
| Runtime y lenguaje | Node.js 24 LTS, TypeScript estricto, npm y `package-lock.json` |
| API y contrato | Hono, Zod, `@hono/zod-openapi` y OpenAPI |
| Datos | PostgreSQL 18 local, `pg`, Drizzle ORM y Drizzle Kit |
| Autenticación | Better Auth con sesiones revocables en PostgreSQL |
| Calidad y operación local | Vitest, ESLint, `tsc`, pruebas de integración con PostgreSQL, logs estructurados y comprobaciones de salud |

## Arquitectura y permisos

Organizar la API como un monolito modular: **identidad y cuentas**, **pacientes y asignaciones clínicas**, **agenda**, **expedientes** y **auditoría**. Las rutas validan entradas y traducen resultados a HTTP; los casos de uso aplican permisos y reglas de negocio; la capa de datos concentra consultas y transacciones.

| Perfil | Acceso |
| --- | --- |
| Paciente | Su perfil y sus citas. Sin acceso directo a notas clínicas desde la API. |
| Profesional clínico | Su agenda y los expedientes de pacientes con asignación vigente. |
| Administrador técnico | Gestiona cuentas, altas de personal y asignaciones. Su rol no concede acceso al contenido clínico. |
| Sin sesión | Canje de una invitación de paciente, inicio de sesión, recuperación y las comprobaciones públicas que se definan. |

La autenticación identifica a la persona. El permiso sobre cada expediente se comprueba por separado, contra la asignación clínica vigente, en cada operación.

## Etapa 0 — Inventario y decisiones de alcance

**Objetivo:** tener una lista verificable de lo que hace el backend anterior y decidir cómo se conserva o reemplaza.

- Inventariar rutas, campos y respuestas de usuarios, administradores, agenda y expedientes. Incluir número de sesiones, motivo de consulta, desencadenantes, plan de orientación y seguimiento.
- Construir una matriz de rol, operación y registro para paciente, profesional asignado, profesional no asignado, administrador técnico y usuario sin sesión.
- Identificar cambios intencionales: nueva sesión, alta de personal restringida, listados filtrados y sustitución del borrado directo por cancelación o archivo.
- Revisar los cambios locales en `node_modules` antes de dejar de rastrearlo. Conservar `package-lock.json` y separar esa limpieza de los cambios funcionales.

**Criterio de salida:** el 100 % de las rutas anteriores tiene un destino documentado: se conserva, se reemplaza con un flujo equivalente o se retira por un motivo explícito.

## Etapa 1 — Base técnica y contrato de la API

**Objetivo:** que la API arranque y se pueda probar sin credenciales ni infraestructura del backend anterior.

- Fijar Node.js 24 LTS y configurar TypeScript estricto, lint, compilación y pruebas. Separar la creación de la aplicación del proceso que abre el puerto.
- Establecer los límites entre los módulos y definir validación de variables de entorno, errores HTTP uniformes, límites de tamaño de peticiones y logs estructurados con identificador de solicitud.
- Excluir SQL, trazas, credenciales y contenido clínico de las respuestas de error. Publicar el contrato OpenAPI en local y distinguir la salud del proceso de la disponibilidad de la base.

**Criterio de salida:** en una instalación limpia funcionan `npm ci`, `npm run typecheck`, `npm run lint`, `npm test` y `npm run build`. La comprobación de disponibilidad devuelve `200` con PostgreSQL accesible y `503` cuando no puede conectarse. Si falta una variable obligatoria, el servicio no arranca e indica cuál falta sin revelar valores.

## Etapa 2 — Modelo de datos y migraciones locales

**Objetivo:** reproducir la base desde cero y mantener la integridad sin depender del frontend.

- Crear migraciones versionadas para cuentas, sesiones, perfiles, asignaciones clínicas, citas, expedientes, historial y auditoría. Conservar `no_control` como identificador del dominio, separado del ID interno de la cuenta.
- Definir claves foráneas, unicidad, campos obligatorios e índices para citas por fechas, asignaciones vigentes y expedientes por paciente. Separar el usuario de base que migra del que usa la aplicación.
- Mantener bases distintas para desarrollo y pruebas. Usar datos ficticios con pacientes asignados y sin asignar, y cuentas de distintos roles.
- Documentar el mapeo del esquema anterior al nuevo y validarlo con datos de ejemplo. No reutilizar hashes, JWT ni secretos del backend anterior.

**Criterio de salida:** las migraciones se aplican en una base vacía y una segunda ejecución no altera el esquema. Las pruebas verifican que PostgreSQL rechaza duplicados y referencias inválidas. Se comprueba una restauración local con datos ficticios.

## Etapa 3 — Identidad, administración y asignaciones

**Objetivo:** cubrir registro, login y gestión de cuentas antes de habilitar rutas con datos sensibles.

- Implementar registro de pacientes por invitación administrativa vinculada a correo y número de control, con un solo uso y caducidad; inicio y cierre de sesión, perfil, cambio y recuperación de contraseña y revocación de sesiones. Probar la recuperación con un canal local, sin conectar un servicio de correo externo.
- Restringir alta y gestión del personal. El profesional activa su cuenta con una invitación de un solo uso y elige su contraseña; la API administrativa no entrega el token de esa invitación. Preparar el alta inicial del administrador mediante un comando local explícito, sin cuenta ni contraseña predeterminadas.
- Configurar cookies `HttpOnly` y `Secure` bajo HTTPS, protección CSRF para operaciones autenticadas por cookie, orígenes permitidos explícitos y límites de intentos. Evitar respuestas que revelen si un correo está registrado.
- Implementar asignación y revocación de pacientes a profesionales. Al revocar, cancelar las citas solicitadas o confirmadas de ese par que todavía no hayan terminado, conservando su historial. Auditar quién hizo cada cambio y comprobar permisos vigentes del lado del servidor.

**Criterio de salida:** el registro público no concede roles de personal, un paciente no puede leer el perfil de otro, una sesión revocada deja de funcionar y un profesional pierde acceso al terminar la asignación. Perfiles y listados no incluyen hashes ni datos de sesión.

## Etapa 4 — Agenda y concurrencia

**Objetivo:** cubrir el ciclo completo de una cita evitando dobles reservas y accesos a agendas ajenas.

- Implementar solicitud, listado, confirmación, reprogramación y cancelación. El paciente solicita citas con profesionales asignados y consulta sus citas; el profesional confirma, reprograma y cancela las que le corresponden.
- Definir estados y transiciones permitidas, paginar listados y representar fechas con zona horaria. Validar que el fin sea posterior al inicio.
- Aplicar en PostgreSQL la regla que impide solapamientos de citas activas para un mismo profesional o paciente. Reprogramar en una transacción para conservar la cita original si el nuevo horario no está disponible.

**Criterio de salida:** el flujo completo pasa por HTTP con datos ficticios. Ante dos solicitudes concurrentes para el mismo horario, como máximo una se confirma y la otra recibe un error de conflicto controlado. Los intentos de leer o modificar citas ajenas se rechazan.

## Etapa 5 — Expedientes clínicos, historial y auditoría

**Objetivo:** conservar la funcionalidad clínica con permisos por paciente y trazabilidad de cada acceso.

- Implementar creación, consulta, listado, actualización y archivo de expedientes para personal clínico con asignación vigente.
- Guardar historial y proteger las ediciones concurrentes para evitar que un cambio sobrescriba a otro silenciosamente.
- Auditar lecturas, modificaciones, archivos y denegaciones relevantes, con actor, registro afectado, fecha y resultado. No incluir notas clínicas, contraseñas, hashes ni tokens en la auditoría.
- Conservar los expedientes archivados. La eliminación definitiva queda pendiente de una política de retención acordada.

**Criterio de salida:** las pruebas de integración cubren la matriz de permisos, incluidos el profesional no asignado, la asignación revocada y el administrador técnico. Las ediciones concurrentes no pierden cambios silenciosamente. Cada acceso clínico autorizado genera el evento de auditoría correspondiente.

## Etapa 6 — Verificación final y transición

**Objetivo:** dejar la rama lista para revisión e integración posterior con el frontend.

- Ejecutar tres recorridos de punta a punta: el paciente se registra y solicita una cita; el profesional gestiona la cita y actualiza un expediente permitido; el administrador gestiona cuentas y asignaciones sin acceder al contenido clínico.
- Probar también entradas inválidas, sesiones caducadas o revocadas, fallos de base de datos y solicitudes concurrentes. Revisar la auditoría de dependencias.
- Documentar el arranque local, variables de entorno, migraciones, datos de prueba, OpenAPI y equivalencias con `/api/v1`. Indicar los cambios que requiere el frontend en sesiones, formatos, errores y estados de citas.

**Criterio de salida:** una persona puede clonar la rama, configurar PostgreSQL local, aplicar las migraciones, levantar la API y ejecutar los tres recorridos con datos ficticios siguiendo la documentación. Compilación, lint y pruebas pasan, y no quedan hallazgos críticos o altos de dependencias sin resolver.

## Orden y seguimiento

Cerrar cada etapa con sus criterios comprobados antes de avanzar: inventario → base técnica → datos → identidad y asignaciones → agenda → expedientes → verificación integral. No habilitar expedientes hasta demostrar con pruebas que el acceso depende de una asignación clínica vigente.
