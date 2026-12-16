import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiOkResponse,
  ApiOperation,
  ApiServiceUnavailableResponse,
  ApiTags,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import {
  createReportSchema,
  type Media,
  type ModerationQueue,
  moderationQueueQuerySchema,
  moderationQueueSchema,
  type ModerationResult,
  moderationResolveSchema,
  moderationResultSchema,
  type ReportReceipt,
  reportReceiptSchema,
  reportUploadSchema,
  type UploadTicket,
  uploadTicketSchema,
} from '@adsapp/shared';
import type { Request } from 'express';
import { createZodDto } from 'nestjs-zod';
import { clientInfo } from '../../common/http/client-info';
import { CurrentUser, type RequestUser, Roles } from '../auth/decorators';
import { MediaDto, UploadConfirmDto } from '../shops/shops.dto';
import { ModerationService } from './moderation.service';
import { ReportsService } from './reports.service';

class CreateReportDto extends createZodDto(createReportSchema) {}
class ReportReceiptDto extends createZodDto(reportReceiptSchema) {}
class ReportUploadDto extends createZodDto(reportUploadSchema) {}
class UploadTicketDto extends createZodDto(uploadTicketSchema) {}
class QueueQueryDto extends createZodDto(moderationQueueQuerySchema) {}
class QueueDto extends createZodDto(moderationQueueSchema) {}
class ResolveDto extends createZodDto(moderationResolveSchema) {}
class ResultDto extends createZodDto(moderationResultSchema) {}

/** Report a fake or unwanted shop, offer, coupon or item (U-20a). Login needed. */
@ApiTags('reports')
@ApiBearerAuth()
@Roles('user', 'owner')
@Controller('reports')
export class ReportsController {
  constructor(private readonly reports: ReportsService) {}

  @Post()
  @ApiOperation({
    summary: 'Report a shop, offer, coupon or item',
    description:
      'One report per user per shop every 30 days. Reports from 3 different users pause the shop until a manager checks it.',
  })
  @ApiCreatedResponse({ type: ReportReceiptDto })
  @ApiConflictResponse({ description: 'ALREADY_REPORTED { retryAfter }' })
  @ApiForbiddenResponse({ description: 'REPORTING_DISABLED' })
  create(@CurrentUser() user: RequestUser, @Body() body: CreateReportDto): Promise<ReportReceipt> {
    return this.reports.create(user.id, body);
  }

  @Post('uploads')
  @ApiOperation({
    summary: 'Pre-signed upload for the optional photo',
    description: 'PUT the file there, then send the key to POST /reports/uploads/confirm.',
  })
  @ApiCreatedResponse({ type: UploadTicketDto })
  upload(@CurrentUser() user: RequestUser, @Body() body: ReportUploadDto): Promise<UploadTicket> {
    return this.reports.upload(user.id, body);
  }

  @Post('uploads/confirm')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Check and prepare the uploaded photo; send the returned key as `photo`',
  })
  @ApiOkResponse({ type: MediaDto })
  @ApiUnprocessableEntityResponse({ description: 'MEDIA_INVALID { field, reason }' })
  @ApiServiceUnavailableResponse({ description: 'MEDIA_NOT_READY: try again' })
  confirmUpload(@CurrentUser() user: RequestUser, @Body() body: UploadConfirmDto): Promise<Media> {
    return this.reports.confirmUpload(user.id, body.key);
  }
}

/** The moderation queue (A-11). Managers and above act; support can only request removals. */
@ApiTags('admin / moderation')
@ApiBearerAuth()
@Roles('super_admin', 'admin', 'manager', 'support')
@Controller('admin/moderation')
export class ModerationController {
  constructor(private readonly moderation: ModerationService) {}

  @Get()
  @ApiOperation({ summary: 'Reports grouped by shop: most reporters first' })
  @ApiOkResponse({ type: QueueDto })
  queue(@Query() q: QueueQueryDto): Promise<ModerationQueue> {
    return this.moderation.queue(q);
  }

  @Post('shops/:shopId/resolve')
  @ApiOperation({
    summary: 'Dismiss, warn, remove content, pause, suspend or restore',
    description:
      'Settles the shop’s open reports (or `reportIds`). The note goes to the owner; reporters are told the outcome. Support: remove_content only, as an approval request.',
  })
  @ApiCreatedResponse({ type: ResultDto })
  resolve(
    @CurrentUser() actor: RequestUser,
    @Param('shopId', new ParseUUIDPipe()) shopId: string,
    @Body() body: ResolveDto,
    @Req() req: Request,
  ): Promise<ModerationResult> {
    return this.moderation.resolve(actor, shopId, body, clientInfo(req).ip);
  }
}
