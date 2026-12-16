import {
  adminChallengeSchema,
  adminLoginSchema,
  adminLoginVerifySchema,
  authResultSchema,
  authUserSchema,
  googleLoginSchema,
  otpSendSchema,
  otpSentSchema,
  otpVerifySchema,
  ownerSignupEmailSchema,
  ownerSignupEmailVerifySchema,
  ownerSignupPhoneSchema,
  ownerSignupPhoneVerifiedSchema,
  ownerSignupPhoneVerifySchema,
  staffChangePasswordSchema,
  staffLoginSchema,
} from '@adsapp/shared';
import { createZodDto, type ZodDto } from 'nestjs-zod';
import type { z } from 'zod';

/** Gives a non-class DTO a name, so OpenAPI doesn't call every one "AugmentedZodDto". */
function named<T extends ZodDto>(dto: T, name: string): T {
  Object.defineProperty(dto, 'name', { value: name });
  return dto;
}

// Request bodies.
// Union schemas (WhatsApp or email) can't be extended as classes: controllers use
// @Body(new ZodValidationPipe(Dto)) + @ApiBody({ type: Dto }) with the *Body type.
export const OtpSendDto = named(createZodDto(otpSendSchema), 'OtpSendDto');
export type OtpSendBody = z.output<typeof otpSendSchema>;
export const OtpVerifyDto = named(createZodDto(otpVerifySchema), 'OtpVerifyDto');
export type OtpVerifyBody = z.output<typeof otpVerifySchema>;

export class GoogleLoginDto extends createZodDto(googleLoginSchema) {}
export class OwnerSignupPhoneDto extends createZodDto(ownerSignupPhoneSchema) {}
export class OwnerSignupPhoneVerifyDto extends createZodDto(ownerSignupPhoneVerifySchema) {}
export class OwnerSignupEmailDto extends createZodDto(ownerSignupEmailSchema) {}
export class OwnerSignupEmailVerifyDto extends createZodDto(ownerSignupEmailVerifySchema) {}
export class AdminLoginDto extends createZodDto(adminLoginSchema) {}
export class AdminLoginVerifyDto extends createZodDto(adminLoginVerifySchema) {}
export class StaffLoginDto extends createZodDto(staffLoginSchema) {}
export class StaffChangePasswordDto extends createZodDto(staffChangePasswordSchema) {}

// Responses (OpenAPI only)
export class OtpSentDto extends createZodDto(otpSentSchema) {}
export class OwnerSignupPhoneVerifiedDto extends createZodDto(ownerSignupPhoneVerifiedSchema) {}
export class AdminChallengeDto extends createZodDto(adminChallengeSchema) {}
export class AuthResultDto extends createZodDto(authResultSchema) {}
export class AuthUserDto extends createZodDto(authUserSchema) {}
