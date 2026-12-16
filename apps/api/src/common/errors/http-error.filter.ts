import {
  type ArgumentsHost,
  Catch,
  type ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { type ApiErrorBody, ErrorCode } from '@adsapp/shared';
import type { Request, Response } from 'express';
import { ZodValidationException } from 'nestjs-zod';
import { AppError } from './app-error';

const STATUS_CODES: Partial<Record<number, ErrorCode>> = {
  [HttpStatus.BAD_REQUEST]: ErrorCode.BAD_REQUEST,
  [HttpStatus.UNAUTHORIZED]: ErrorCode.UNAUTHORIZED,
  [HttpStatus.FORBIDDEN]: ErrorCode.FORBIDDEN,
  [HttpStatus.NOT_FOUND]: ErrorCode.NOT_FOUND,
  [HttpStatus.CONFLICT]: ErrorCode.CONFLICT,
  [HttpStatus.TOO_MANY_REQUESTS]: ErrorCode.RATE_LIMITED,
};

/** Turns any thrown value into an HTTP status and an `ApiErrorBody`. */
export function toErrorResponse(exception: unknown): { status: number; body: ApiErrorBody } {
  if (exception instanceof AppError) {
    return { status: exception.getStatus(), body: exception.getResponse() as ApiErrorBody };
  }

  if (exception instanceof ZodValidationException) {
    return {
      status: HttpStatus.BAD_REQUEST,
      body: {
        code: ErrorCode.VALIDATION_FAILED,
        message: 'Some fields are invalid',
        details: { issues: zodIssues(exception.getZodError()) },
      },
    };
  }

  if (exception instanceof HttpException) {
    const status = exception.getStatus();
    if (status >= 500) return internal();
    return {
      status,
      body: { code: STATUS_CODES[status] ?? ErrorCode.BAD_REQUEST, message: exception.message },
    };
  }

  return internal();
}

function internal() {
  return {
    status: HttpStatus.INTERNAL_SERVER_ERROR,
    body: { code: ErrorCode.INTERNAL, message: 'Something went wrong. Please try again.' },
  };
}

function zodIssues(error: unknown): { path: string; message: string }[] {
  const issues = (error as { issues?: { path: PropertyKey[]; message: string }[] })?.issues ?? [];
  return issues.map((i) => ({ path: i.path.map(String).join('.'), message: i.message }));
}

/** Global filter: every error response is `{ code, message, details? }`. */
@Catch()
export class HttpErrorFilter implements ExceptionFilter {
  private readonly logger = new Logger('HttpError');

  catch(exception: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const res = http.getResponse<Response>();
    const req = http.getRequest<Request>();
    const { status, body } = toErrorResponse(exception);

    if (status === Number(HttpStatus.SERVICE_UNAVAILABLE) && exception instanceof AppError) {
      // Expected "not available right now" answers (payments off, WhatsApp
      // capped, photo still processing): one line, no stack, so they don't
      // flood error tracking (TEST-14). Unknown errors keep the full stack.
      this.logger.warn(`${req.method} ${req.originalUrl} → 503 ${body.code}: ${body.message}`);
    } else if (status >= 500) {
      const stack = exception instanceof Error ? exception.stack : String(exception);
      this.logger.error(`${req.method} ${req.originalUrl} failed`, stack);
    }
    const retryAfter = body.details?.retryAfter;
    if (typeof retryAfter === 'number') res.setHeader('Retry-After', String(retryAfter));
    if (!res.headersSent) res.status(status).json(body);
  }
}
