import type { Context } from 'hono';
import { errorResponse } from './errors.js';

export function validationHook(result: { success: boolean }, c: Context) {
  if (!result.success) {
    return errorResponse(c, 422);
  }
}
