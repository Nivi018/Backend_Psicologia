# Transición del backend legado a `/api/v1`

Este documento cubre el inventario de la etapa 0 de [PLAN.md](../PLAN.md) y sirve de referencia para integrar el frontend. Las tablas distinguen el comportamiento observado en el legado del contrato de `/api/v1`. Para esquemas de peticiones y respuestas, consulta `/api/v1/openapi.json` en el servidor local. El alcance de validación es PostgreSQL local con datos ficticios.

## Inventario y equivalencias HTTP

Cobertura: **20 de 20 operaciones efectivas** (4 de usuarios, 4 de administración, 5 de agenda, 5 de expedientes y 2 de diagnóstico), más una declaración duplicada e inalcanzable de `GET /`. El inventario parte de `server.js`, `rutas/`, `controllers/` y `models/` en el commit legado `24efbe1`. En la columna de destino, todas las rutas abreviadas llevan el prefijo `/api/v1`.

### Usuarios y administración

| Ruta legada | Entrada y permiso efectivos | Respuesta legada | Destino y cambio |
| --- | --- | --- | --- |
| `GET /api/users/getAll` | Sin entrada; llama a `authorizeAdmin` sin haber cargado `req.user` mediante `verifyToken`. | En el montaje actual falla con `500`; si se alcanzara el controlador, `200` con filas completas de `usuario`, incluido `password`. | **Reemplaza:** `GET /admin/patients`, solo administración técnica, listado paginado con campos administrativos explícitos. |
| `POST /api/users/create` | Pública; cuerpo de paciente (§ Campos), solo comprueba `email` y `password`. Acepta `rol` del cuerpo; por defecto `usuario`. | `201 {success,message,data}` con `data = no_control`; `400` si faltan los campos requeridos por el controlador; `500` en otros fallos. | **Reemplaza:** `POST /patients/register`; crea cuenta y perfil solo con invitación de un uso emitida por administración y ligada a `email` y `no_control`. El servidor fija el rol. |
| `POST /api/users/login` | Pública; `email`, `password`. | `200 {success,message,token}` con JWT de una hora (`id = no_control`, `email`, `rol`); `404` si el correo no existe, `401` si la contraseña no coincide, `500` en otros fallos. | **Reemplaza:** `POST /auth/sign-in/email`; sesión revocable por cookie y respuesta de autenticación nativa. El fallo de credenciales no distingue correo inexistente de contraseña incorrecta. |
| `GET /api/users/getUserData` | JWT; toma `id` del token y lo busca como `usuario.no_control`; el controlador no comprueba el rol. | `200 {success,no_control,rol,email}`; `404` si no encuentra usuario, `500` en otros fallos, más los errores del JWT. | **Reemplaza:** `GET /me`; devuelve el perfil propio según la cuenta de la sesión. |
| `GET /api/admin/getAllAdmin` | Pública; sin entrada. | `200` con filas completas de `administradores`, incluido `password`; `500` en fallo. | **Reemplaza:** `GET /admin/staff`, solo administración técnica; lista personal con proyección explícita. |
| `POST /api/admin/createAdmin` | Pública; comprueba `nombre`, `apellido`, `email`, `password`; el modelo también consume `no_control`. | `201 {success,message,data}` con `data = id`; `400` por campos requeridos ausentes, `500` en otros fallos. | **Reemplaza:** `POST /admin/staff` emite una invitación clínica al correo indicado y no devuelve el token. El profesional usa `POST /staff/register` para elegir su contraseña. El primer administrador se crea mediante comando local. |
| `POST /api/admin/loginAdmin` | Pública; `email`, `password`. | `200 {success,message,token}` con JWT de una hora (`id = administradores.id`, `email`, `rol = admin`); `404` si el correo no existe, `401` si la contraseña no coincide, `500` en otros fallos. | **Reemplaza:** `POST /auth/sign-in/email`, el mismo inicio de sesión para todos los perfiles. |
| `GET /api/admin/getAdminData` | JWT; exige `rol = admin` en el controlador y busca por `administradores.id`. | `200 {success,id,no_control,rol,email}`; `403` por rol, `404` si no encuentra administrador, `500` en otros fallos, más los errores del JWT. | **Reemplaza:** `GET /me`; el ID de cuenta nuevo y `no_control` son distintos. |

El middleware legado `verifyToken` devuelve `403` si no hay encabezado `Authorization` y `401` si no valida el JWT. Los errores de cuentas suelen llevar `{success:false,message}`; algunos `500` agregan el mensaje interno en `error`. Los listados de cuentas devuelven arrays sin paginar.

### Agenda

Todas las rutas legadas de agenda están montadas sin middleware de autenticación. Los errores devuelven `{message}`. En la API nueva se filtra por actor y, para el profesional, por su participación en la cita; un filtro de cliente nunca amplía ese alcance.

| Ruta legada | Entrada | Respuesta legada | Destino y cambio |
| --- | --- | --- | --- |
| `GET /api/agenda/getAllEvents` | Ninguna. | `200` array de filas completas, incluso vacío; `500` en fallo. | **Reemplaza:** `GET /appointments`, listado paginado de citas propias. Se retira la vista global. |
| `POST /api/agenda/createEvent` | Cuerpo: `no_control_user`, `no_control_admin`, `title`, `session_number`, `start_time`, `end_time`, `status`. | `201 {id}`; `500` en fallo. | **Reemplaza:** `POST /appointments`, solicitud del paciente para sí mismo y solo con un profesional que tenga una asignación clínica vigente con él. El servidor verifica esa relación y crea la cita en estado inicial. |
| `GET /api/agenda/getEvents/:no_control` | `no_control` del paciente en la ruta. | `200` array de filas si hay resultados; `404` si no hay citas; `500` en fallo. | **Reemplaza:** `GET /appointments` para el paciente autenticado; para profesionales, filtro por paciente dentro de su propia agenda. Un listado válido sin resultados devuelve una colección vacía. |
| `PUT /api/agenda/updateEvent/:id` | `id` en ruta y cuerpo con `title`, `session_number`, `start_time`, `end_time`, `status`; no cambia los participantes. | `200` fila actualizada; `404` si no existe, `500` en fallo. | **Reemplaza:** `PATCH /appointments/:id` para corregir título o número de sesión y acciones `POST /appointments/:id/confirm`, `/reschedule` y `/cancel` (todas bajo `/appointments/:id`). Se retira la edición arbitraria de `status`. |
| `DELETE /api/agenda/deleteEvent/:id` | `id` en ruta. | `200 {message}`; `404` si no existe, `500` en fallo. Elimina la fila. | **Reemplaza:** `POST /appointments/:id/cancel`; conserva la cita y su estado. |

### Expedientes

Todas las rutas legadas de expedientes están montadas sin middleware de autenticación. El destino clínico exige que el actor sea profesional y tenga una asignación **vigente** con el paciente de cada expediente, incluidas las búsquedas por ID y las escrituras.

| Ruta legada | Entrada | Respuesta legada | Destino y cambio |
| --- | --- | --- | --- |
| `GET /api/expediente/getAllExpediente` | Ninguna. | `200` array de filas completas, incluso vacío; `500 {message}` en fallo. | **Reemplaza:** `GET /records`, listado paginado limitado a pacientes con asignación vigente. Se retira la vista global. |
| `POST /api/expediente/expedientes` | Cuerpo: `no_control`, `numero_sesiones`, `motivo_consulta`, `desencadenantes_motivo`, `plan_orientacion`, `seguimiento`. | `201 {no_control}` del paciente, no el ID del expediente; `500 {message}` en fallo. | **Reemplaza:** `POST /records`, creación para un paciente asignado. El frontend usa la identidad del expediente devuelta por el nuevo contrato. |
| `GET /api/expediente/expedientes/:no_control` | `no_control` del paciente en la ruta. | `200 {usuario,expedientes}`; `usuario` es la fila completa e incluye `password`. Si no existe el paciente, el modelo lanza antes del `404` del controlador y responde `500 {error}`. | **Reemplaza:** `GET /records` filtrado por paciente y `GET /records/:id` para detalle. Se retira la fila de usuario completa del resultado clínico. |
| `PUT /api/expediente/expedienteUpdate/:id` | `id` en ruta; cuerpo con los cinco campos clínicos de creación, sin `no_control`. | `200` fila actualizada; `404` si no existe, `500 {message}` en fallo. | **Reemplaza:** `PATCH /records/:id`, edición con control de concurrencia e historial. |
| `DELETE /api/expediente/expedienteDelete/:id` | `id` en ruta. | `200 {message,expedienteEliminado}` con la fila eliminada; `404` si no existe, `500 {message}` en fallo. | **Reemplaza:** `POST /records/:id/archive`, conserva el expediente y su historial; el borrado definitivo queda pendiente de una política de retención. |

### Diagnóstico y manejo global

| Declaración legada | Comportamiento | Destino |
| --- | --- | --- |
| Primer `GET /` | Público; `200` texto de saludo, responde antes de los middlewares globales. | **Retira** el saludo; para comprobar el servicio, usar la comprobación de salud del proceso. |
| Segundo `GET /` | Inalcanzable: el primer handler termina la respuesta. | **Retira** la declaración duplicada. |
| `GET /test` | Público; `200` texto fijo, sin comprobar PostgreSQL. | **Reemplaza** por `GET /health/live` y `GET /health/ready`; esta última devuelve `200` o `503`. |

El `404` de rutas no registradas y el manejador de errores no son rutas de negocio. El legado responde `{success:false,message,error}` y expone la traza en desarrollo. La API nueva usará errores de aplicación uniformes sin SQL, trazas ni datos sensibles, y conservará el formato nativo en `/auth`.

## Matriz de permisos objetivo

«Asignado» y «no asignado» se refieren al **paciente del registro que se intenta operar**, nunca a un rol distinto. «Cita propia» significa que el actor es uno de sus participantes. El paciente solo puede solicitar cita con un profesional asignado y consultar sus propias citas. El profesional participante confirma, reprograma y cancela, sujeto al estado de la cita.

| Operación y registro | Sin sesión | Paciente | Profesional asignado | Profesional no asignado | Administrador técnico |
| --- | --- | --- | --- | --- | --- |
| Canjear invitación para registrar una cuenta de paciente | Sí, con invitación válida para su correo y número de control | — | — | — | — |
| Emitir invitación de registro ligada a correo y número de control | No | No | No | No | Sí |
| Iniciar sesión o solicitar recuperación | Sí | Flujo público | Flujo público | Flujo público | Flujo público |
| `GET /me`, cerrar sesión, cambiar contraseña, listar y revocar sesiones | No | Solo cuenta propia | Solo cuenta propia | Solo cuenta propia | Solo cuenta propia |
| Listar o gestionar cuentas en `/admin/patients` y `/admin/staff` | No | No | No | No | Sí, datos administrativos |
| Consultar, crear y revocar asignaciones en `/admin/assignments` | No | No | No | No | Sí |
| Solicitar cita (`POST /appointments`) | No | Solo para sí mismo, con profesional con asignación vigente | No | No | No |
| Listar o leer citas | No | Solo citas propias | Solo citas propias | Solo citas propias, si ya es participante; nunca por mera coincidencia de paciente | No |
| Confirmar, reprogramar o cancelar una cita | No | No | Solo como profesional participante y si el estado lo permite | No | No |
| Crear, listar y leer expedientes | No | No, incluso si es titular | Sí, para ese paciente | No | No |
| Editar o archivar un expediente | No | No | Sí, para ese paciente | No | No |
| Comprobaciones públicas definidas | Sí | Sí | Sí | Sí | Sí |

La revocación de la asignación retira inmediatamente el acceso clínico y cancela las citas solicitadas o confirmadas de ese par que todavía no hayan terminado. Conserva las citas como historial de sus participantes. La sesión por sí sola no autoriza una operación sobre expedientes. El filtro por paciente tampoco sustituye la verificación del registro. Las consultas y escrituras clínicas registran actor, expediente, fecha y resultado cuando corresponda, incluidas denegaciones relevantes, sin copiar notas clínicas ni datos de autenticación. El frontend debe manejar sesión ausente o revocada (`401`), rol o asignación insuficientes (`403`) y acceso a un expediente concreto inexistente o no visible (`404`).

## Campos y mapeo de datos

Se toma como fuente operativa el SQL de los modelos. El archivo `db/sb.sql` del commit legado contiene un bloque comentado con las cuatro tablas que esperan esos modelos y una tabla distinta `usuarios` (plural) fuera del comentario, no referenciada por ellos. Ese archivo no es una migración reproducible: incluye una coma final en el `CREATE TABLE usuarios` y el bloque de referencia escribe `apeliido` donde el modelo usa `apellido`. Sus datos de ejemplo y `usuarios.session_token` no se trasladan.

| Origen legado | Entidad / destino lógico | Reglas de traducción |
| --- | --- | --- |
| `usuario.no_control` | Perfil de paciente: `no_control` | Identificador de dominio único del paciente, separado de la clave de cuenta de Better Auth. Usar una correspondencia de IDs para enlazar citas y expedientes. |
| `usuario.nombre`, `apellido`, `sexo`, `edad`, `estado_civil`, `direccion`, `telefono`, `ingenieria`, `modalidad`, `semestre`, `fecha_registro` | Perfil de paciente | Conservar semántica de identificación, contacto, datos académicos y fecha de registro; distinguir esta fecha de la de creación de la nueva cuenta. Tratar el teléfono como texto; no deducir fecha de nacimiento a partir de `edad`. |
| `usuario.email`, `administradores.email` | Correo de la cuenta de identidad | Las tablas antiguas tienen unicidad por separado. Detectar duplicados entre orígenes y resolverlos explícitamente antes de vincular; el correo coincidente no prueba que dos filas sean la misma persona. |
| `usuario.rol` (por defecto `usuario`) | Rol paciente | No arrastrar roles privilegiados del registro legado; validar discrepancias antes de asignar roles. |
| `administradores.id`, `no_control`, `nombre`, `apellido`, `rol` (DDL: `administrador`; JWT: `admin`) | Identidad y perfil de personal | Guardar correspondencias por `id` y `no_control` como claves legadas distintas. Conservar el número de control como dato de dominio si corresponde. Clasificar explícitamente como profesional clínico o administrador técnico: el rol anterior no distingue esas funciones. |
| `usuario.password`, `administradores.password`, JWT legados | Autenticación de Better Auth | No trasladar hashes, JWT, secretos ni sesiones. Crear cuentas ficticias con credenciales nuevas para comprobar el flujo local. |
| `agenda.id`, `no_control_user`, `no_control_admin` | Cita e IDs de participantes | Enlazar el paciente por `usuario.no_control` y el profesional por `administradores.no_control`, **no** por `administradores.id`. Revisar referencias nulas o sin correspondencia y personal que no se haya clasificado como clínico. Conservar correspondencia del ID de cita si cambia. |
| `agenda.title`, `session_number` | Título y número de sesión de la cita | Conservar ambos valores; `session_number` identifica la sesión de esa cita, distinto de `expediente.numero_sesiones`. |
| `agenda.start_time`, `end_time` | Intervalo de la cita con zona horaria | El DDL anterior declara `TIMESTAMP` sin zona. Acordar zona de origen antes de convertir; revisar horarios ambiguos, nulos, intervalos invertidos y solapamientos. En HTTP usar fechas ISO 8601 con desplazamiento o `Z`. |
| `agenda.estatus` (entrada legada: `status`) | Estado de cita y transiciones explícitas | El legado acepta texto libre y el DDL no define catálogo. El nuevo ciclo usa `requested`, `confirmed` y `cancelled`. Una reprogramación cambia el horario y conserva el estado vigente. No asignar un estado por defecto a valores históricos desconocidos. |
| `expediente.id`, `no_control` | Expediente y referencia al paciente | Mantener la relación uno a muchos: un paciente puede tener varios expedientes. Resolver la referencia por `usuario.no_control` y mantener una correspondencia de IDs de expediente. |
| `expediente.numero_sesiones`, `motivo_consulta`, `desencadenantes_motivo`, `plan_orientacion`, `seguimiento` | Datos clínicos del expediente | Preservar el número de sesiones, el motivo, los desencadenantes, el plan de orientación y el seguimiento. Distinguir valor ausente de cero o texto vacío según las validaciones del nuevo esquema. |
| Sin tablas legadas equivalentes | Invitaciones de paciente, asignaciones clínicas, historial, archivo y auditoría | Emitir invitaciones de un solo uso desde administración, ligadas a correo y número de control. Una cita histórica no otorga una asignación vigente. Crear asignaciones explícitas; iniciar el historial y la auditoría en el sistema nuevo. No reconstruir expedientes eliminados ni inventar eventos históricos. |

**Comprobación del mapeo con datos ficticios:** una fila `usuario.no_control = 101` y una fila `administradores.id = 7, no_control = 9007` clasificada como profesional producen dos cuentas distintas. Una cita con `(no_control_user, no_control_admin) = (101, 9007)` y un expediente con `no_control = 101` se vinculan al mismo perfil de paciente; la cita queda vinculada al profesional de número `9007`. El expediente solo se vuelve accesible para ese profesional tras crear una asignación para el paciente; al revocarla, pierde acceso. Verificar también rechazo de referencias inválidas y detección de correo repetido antes de aceptar la correspondencia. Este ejemplo especifica el resultado esperado; no es una importación ejecutada.

## Adaptación del frontend

1. **Identidad:** usar `POST /api/v1/patients/register` para canjear una invitación enviando `invitationToken`, `email` y `controlNumber`; `POST /api/v1/staff/register` no pide `controlNumber`. Ambos piden `givenName`, `familyName` y `password`. Después del registro, iniciar sesión con `POST /api/v1/auth/sign-in/email` y `{email,password}`. Usar las cookies de sesión del navegador, habilitar credenciales en peticiones desde otro origen autorizado y quitar el uso de `Authorization: Bearer`. `GET /api/v1/me` devuelve el perfil.
2. **Administración:** usar `GET /admin/patients`, `GET /admin/staff`, `POST /admin/patient-invitations` con `{email,controlNumber}` y `POST /admin/staff` con `{email}`. La invitación de personal solo se entrega por el canal privado descrito en el [README](../README.md); la de paciente devuelve el token una sola vez. Crear y consultar asignaciones con `POST` y `GET /admin/assignments`; revocarlas con `POST /admin/assignments/:id/revoke`.
3. **Agenda:** consultar contrapartes vigentes con `GET /me/assignments`. El paciente envía `clinicianId`, `title`, `sessionNumber`, `startsAt` y `endsAt` a `POST /appointments`; lista sus citas con `GET /appointments`. El profesional usa las acciones explícitas para confirmar, reprogramar y cancelar. Enviar fechas con zona y manejar `409` cuando el horario esté ocupado: si una reprogramación falla, la cita conserva el horario anterior.
4. **Expedientes:** usar el ID para detalle, edición y archivo, y `patientId` para filtrar el listado. Enviar la última `version` en el cuerpo de `PATCH /records/:id` o `POST /records/:id/archive`. Si recibe `409`, recargar antes de reintentar. El listado por defecto excluye archivados y usa `nextCursor` para avanzar.
5. **Respuestas:** las rutas de negocio usan OpenAPI; los errores de aplicación tienen `{error:{code,message},requestId}`. Las rutas `/auth` mantienen el comportamiento de Better Auth con respuestas de sesión saneadas. Los listados paginados de agenda y administración devuelven `{items,limit,offset,hasMore}`. La interfaz puede ocultar acciones según el perfil, pero los permisos se aplican en el servidor.

### Rutas de sesión

| Operación | Ruta bajo `/api/v1` |
| --- | --- |
| Login, sesión y cierre | `POST /auth/sign-in/email`, `GET /auth/get-session`, `POST /auth/sign-out` |
| Cambio de contraseña | `POST /auth/change-password` con `currentPassword` y `newPassword` |
| Recuperación | `POST /auth/request-password-reset` con `email` y destino autorizado en `redirectTo`; `POST /auth/reset-password` con `token` y `newPassword` |
| Listar y revocar una sesión propia | `GET /me/sessions`, `DELETE /me/sessions/:id` |
| Revocar las sesiones propias en conjunto | `POST /auth/revoke-sessions`, `POST /auth/revoke-other-sessions` |

## Verificación de transición

- **Etapa 0:** las 20 operaciones efectivas y la declaración duplicada tienen destino. `git ls-files node_modules` no encontró archivos rastreados en el estado auditado; `package-lock.json` forma parte del repositorio. No se requiere limpieza de dependencias para este documento.
- **Reproducción local:** los comandos, roles de PostgreSQL, variables y rutas de salud están en el [README](../README.md). Las pruebas de integración preparan sus propios datos ficticios y una base temporal.
- **Recorridos de etapa 6:** (1) paciente canjea una invitación, inicia sesión, solicita cita con el profesional asignado y consulta sus propias citas; (2) profesional confirma, reprograma y cancela la cita, edita un expediente asignado y pierde acceso clínico al revocar la asignación; (3) administrador emite invitaciones y gestiona cuentas y asignaciones, con denegación de contenido clínico. Comprobar rechazo de registro sin invitación, con correo o número de control distinto o con invitación ya usada; comprobar también que dos canjes simultáneos no creen dos cuentas y que el paciente no pueda solicitar cita con un profesional no asignado ni ejecutar acciones de gestión. Incluir sesión caducada o revocada, PostgreSQL inaccesible, conflictos de agenda y de edición, y validación del ejemplo de mapeo.
