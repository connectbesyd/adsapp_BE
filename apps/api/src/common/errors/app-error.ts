import { HttpException, HttpStatus } from '@nestjs/common';
import { type ApiErrorBody, ErrorCode } from '@adsapp/shared';

/**
 * The one exception domain code throws. Rendered as `{ code, message, details? }`
 * by HttpErrorFilter.
 *
 *   throw new AppError(ErrorCode.PLAN_LIMIT_REACHED, 'Upgrade to add more items', HttpStatus.FORBIDDEN);
 */
export class AppError extends HttpException {
  constructor(
    readonly code: ErrorCode,
    message: string,
    status: HttpStatus,
    readonly details?: Record<string, unknown>,
  ) {
    const body: ApiErrorBody = details ? { code, message, details } : { code, message };
    super(body, status);
  }
}

export function rateLimited(retryAfter: number, message = 'Too many requests. Try again later.') {
  return new AppError(ErrorCode.RATE_LIMITED, message, HttpStatus.TOO_MANY_REQUESTS, {
    retryAfter,
  });
}
