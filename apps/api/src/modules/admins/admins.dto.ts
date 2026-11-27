import {
  activityLogPageSchema,
  activityLogQuerySchema,
  adminAccountListSchema,
  adminAccountSchema,
  adminInviteResultSchema,
  adminSetPasswordSchema,
  inviteAdminSchema,
  setupLinkSentSchema,
  updateAdminSchema,
} from '@adsapp/shared';
import { createZodDto } from 'nestjs-zod';

// Query strings
export class ActivityLogQueryDto extends createZodDto(activityLogQuerySchema) {}

// Request bodies
export class InviteAdminDto extends createZodDto(inviteAdminSchema) {}
export class UpdateAdminDto extends createZodDto(updateAdminSchema) {}
export class AdminSetPasswordDto extends createZodDto(adminSetPasswordSchema) {}

// Responses (OpenAPI only)
export class AdminAccountDto extends createZodDto(adminAccountSchema) {}
export class AdminAccountListDto extends createZodDto(adminAccountListSchema) {}
export class AdminInviteResultDto extends createZodDto(adminInviteResultSchema) {}
export class SetupLinkSentDto extends createZodDto(setupLinkSentSchema) {}
export class ActivityLogPageDto extends createZodDto(activityLogPageSchema) {}
