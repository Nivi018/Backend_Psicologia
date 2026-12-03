# Identidad

Las rutas se montan bajo `/api/v1`.

- **Paciente:** `POST /admin/patient-invitations` recibe `email` y `controlNumber` y entrega al administrador el token una sola vez. El paciente canjea la invitación en `POST /patients/register` con `invitationToken`, `email`, `controlNumber`, `password`, `givenName` y `familyName`, además de los campos de perfil opcionales.
- **Profesional:** `POST /admin/staff` recibe únicamente `email`. La API devuelve `id` y `expiresAt`; el token llega al profesional mediante el callback privado `deliverStaffInvitation`. Si el canal no está disponible, se responde `503`. El profesional elige su contraseña en `POST /staff/register` y envía `invitationToken`, `email`, `password`, `givenName` y `familyName`.
- Ambas invitaciones vencen a las 24 horas y solo se pueden canjear una vez. Los tokens se guardan únicamente como hashes. Mantén los tokens y los enlaces de recuperación fuera de los logs.
- El login y el cambio de contraseña conservan las cookies de Better Auth. Sus respuestas JSON y la de `GET /auth/get-session` omiten el token de sesión. Usa `GET /me/sessions` para listar sesiones propias vigentes y `DELETE /me/sessions/{id}` para revocarlas por ID. La recuperación usa el callback local de `createAuth`.
- `GET /me/assignments` lista las asignaciones vigentes del paciente o el profesional. `POST /admin/assignments/{id}/revoke` revoca la asignación y cancela las citas solicitadas o confirmadas de ese par que aún no han terminado.

## Alta local de administrador

Ejecuta `npm run admin:create` en una instalación local ya migrada. El comando lee `DATABASE_URL`, `ADMIN_EMAIL`, `ADMIN_GIVEN_NAME`, `ADMIN_FAMILY_NAME` y `ADMIN_PASSWORD` del entorno; la contraseña no se pasa como argumento ni se guarda en `.env.example`. En PowerShell puedes introducirla sin mostrarla y retirarla del entorno al terminar:

```powershell
$env:ADMIN_PASSWORD = Read-Host -MaskInput 'Contraseña del administrador'
try { npm run admin:create } finally { Remove-Item Env:ADMIN_PASSWORD }
```
