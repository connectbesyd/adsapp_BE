import { BadRequestException, HttpStatus, NotFoundException } from '@nestjs/common';
import { ErrorCode } from '@adsapp/shared';
import { ZodValidationException } from 'nestjs-zod';
import { z } from 'zod';
import { AppError, rateLimited } from './app-error';
import { toErrorResponse } from './http-error.filter';

describe('toErrorResponse', () => {
  it('passes AppError code, message and details through', () => {
    const error = new AppError(ErrorCode.OTP_INVALID, 'Wrong code', HttpStatus.BAD_REQUEST, {
      attemptsLeft: 2,
    });
    expect(toErrorResponse(error)).toEqual({
      status: 400,
      body: { code: 'OTP_INVALID', message: 'Wrong code', details: { attemptsLeft: 2 } },
    });
  });

  it('includes retryAfter on rate limits', () => {
    expect(toErrorResponse(rateLimited(42))).toMatchObject({
      status: 429,
      body: { code: 'RATE_LIMITED', details: { retryAfter: 42 } },
    });
  });

  it('turns zod validation errors into VALIDATION_FAILED with field paths', () => {
    const result = z.object({ phone: z.string() }).safeParse({ phone: 1 });
    const { status, body } = toErrorResponse(new ZodValidationException(result.error));
    expect(status).toBe(400);
    expect(body.code).toBe('VALIDATION_FAILED');
    expect(body.details).toEqual({
      issues: [{ path: 'phone', message: expect.any(String) as string }],
    });
  });

  it('maps built-in Nest exceptions by status', () => {
    expect(toErrorResponse(new NotFoundException('Cannot GET /x')).body).toEqual({
      code: 'NOT_FOUND',
      message: 'Cannot GET /x',
    });
    expect(toErrorResponse(new BadRequestException('bad json')).body.code).toBe('BAD_REQUEST');
  });

  it('hides internal error details', () => {
    expect(toErrorResponse(new Error('db password is hunter2'))).toEqual({
      status: 500,
      body: { code: 'INTERNAL', message: 'Something went wrong. Please try again.' },
    });
  });
});
