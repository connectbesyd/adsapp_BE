import {
  contactSendSchema,
  contactVerifySchema,
  deleteAccountSchema,
  deleteAccountSendSchema,
  followingListSchema,
  followStateSchema,
  muteFollowSchema,
  profileSchema,
  savedLocationInputSchema,
  savedLocationListSchema,
  savedLocationSchema,
  updateProfileSchema,
} from '@adsapp/shared';
import { createZodDto, type ZodDto } from 'nestjs-zod';
import type { z } from 'zod';

/** Gives a non-class DTO a name, so OpenAPI doesn't call it "AugmentedZodDto". */
function named<T extends ZodDto>(dto: T, name: string): T {
  Object.defineProperty(dto, 'name', { value: name });
  return dto;
}

// Request bodies. Phone-or-email unions can't be classes: use @Body(new ZodValidationPipe(Dto)).
export const ContactSendDto = named(createZodDto(contactSendSchema), 'ContactSendDto');
export type ContactSendBody = z.output<typeof contactSendSchema>;
export const ContactVerifyDto = named(createZodDto(contactVerifySchema), 'ContactVerifyDto');
export type ContactVerifyBody = z.output<typeof contactVerifySchema>;

export class UpdateProfileDto extends createZodDto(updateProfileSchema) {}
export class SavedLocationInputDto extends createZodDto(savedLocationInputSchema) {}
export class MuteFollowDto extends createZodDto(muteFollowSchema) {}
export class DeleteAccountSendDto extends createZodDto(deleteAccountSendSchema) {}
export class DeleteAccountDto extends createZodDto(deleteAccountSchema) {}

// Responses (OpenAPI only)
export class ProfileDto extends createZodDto(profileSchema) {}
export class SavedLocationDto extends createZodDto(savedLocationSchema) {}
export class SavedLocationListDto extends createZodDto(savedLocationListSchema) {}
export class FollowStateDto extends createZodDto(followStateSchema) {}
export class FollowingListDto extends createZodDto(followingListSchema) {}
