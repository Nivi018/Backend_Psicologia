import type { Context } from 'hono';
import { HTTPException } from 'hono/http-exception';

const errors = {
  400: ['BAD_REQUEST', 'Solicitud inválida.'],
  401: ['UNAUTHENTICATED', 'Se requiere una sesión válida.'],
  403: ['FORBIDDEN', 'Acceso denegado.'],
  404: ['NOT_FOUND', 'Recurso no encontrado.'],
  409: ['CONFLICT', 'La solicitud entra en conflicto con el estado actual.'],
  413: ['PAYLOAD_TOO_LARGE', 'El cuerpo de la solicitud supera el tamaño permitido.'],
  415: ['UNSUPPORTED_MEDIA_TYPE', 'El tipo de contenido no es compatible.'],
  422: ['VALIDATION_ERROR', 'Los datos de la solicitud no son válidos.'],
  429: ['TOO_MANY_REQUESTS', 'Demasiadas solicitudes.'],
  500: ['INTERNAL_ERROR', 'Ocurrió un error interno.'],
  503: ['SERVICE_UNAVAILABLE', 'El servicio no está disponible.'],
} as const;

type ErrorStatus = keyof typeof errors;

export class HttpError extends Error {
  constructor(
    readonly status: Exclude<ErrorStatus, 415 | 500>,
    message: string,
    readonly code: string = errors[status][0],
  ) {
    super(message);
    this.name = 'HttpError';
  }
}

export function errorResponse<S extends ErrorStatus>(
  c: Context,
  status: S,
  code: string = errors[status][0],
  message: string = errors[status][1],
) {
  return c.json({ error: { code, message }, requestId: c.get('requestId') }, status);
}

export function handleError(error: Error, c: Context) {
  if (error instanceof HttpError) {
    return errorResponse(c, error.status, error.code, error.message);
  }

  if (error instanceof HTTPException && Object.hasOwn(errors, error.status)) {
    return errorResponse(c, error.status as ErrorStatus);
  }

  return errorResponse(c, 500);
}
