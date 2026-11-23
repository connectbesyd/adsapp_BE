import { Controller, Get, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { ActivityLogPage } from '@adsapp/shared';
import { CurrentUser, type RequestUser, Roles } from '../auth/decorators';
import { ActivityLogService } from './activity-log.service';
import { ActivityLogPageDto, ActivityLogQueryDto } from './admins.dto';

/** Activity log (A-16): newest first, filtered, 50 per page by default. */
@ApiTags('admin / activity log')
@ApiBearerAuth()
@Roles('super_admin', 'admin', 'manager', 'support')
@Controller('admin/activity-log')
export class ActivityLogController {
  constructor(private readonly log: ActivityLogService) {}

  @Get()
  @ApiOperation({
    summary: 'Who did what, when',
    description:
      'Super admin and admin see every entry, a manager sees their own and their support team’s, support sees only their own. Newest first; pass `nextCursor` as `cursor` for older entries.',
  })
  @ApiOkResponse({ type: ActivityLogPageDto })
  list(
    @CurrentUser() actor: RequestUser,
    @Query() query: ActivityLogQueryDto,
  ): Promise<ActivityLogPage> {
    return this.log.list(actor, query);
  }
}
