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
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import {
  type Approval,
  approvalDecisionSchema,
  type ApprovalList,
  approvalListSchema,
  approvalQuerySchema,
  approvalSchema,
} from '@adsapp/shared';
import type { Request } from 'express';
import { createZodDto } from 'nestjs-zod';
import { clientInfo } from '../../common/http/client-info';
import { CurrentUser, type RequestUser, Roles } from '../auth/decorators';
import { ApprovalsService } from './approvals.service';

class ApprovalQueryDto extends createZodDto(approvalQuerySchema) {}
class ApprovalListDto extends createZodDto(approvalListSchema) {}
class ApprovalDto extends createZodDto(approvalSchema) {}
class ApprovalDecisionDto extends createZodDto(approvalDecisionSchema) {}

/** Approval requests (A-15): the super admin decides; others see their own requests. */
@ApiTags('admin / approvals')
@ApiBearerAuth()
@Controller('admin/approvals')
export class ApprovalsController {
  constructor(private readonly approvals: ApprovalsService) {}

  @Roles('super_admin', 'admin', 'manager', 'support')
  @Get()
  @ApiOperation({ summary: 'Pending (oldest first), approved or rejected requests' })
  @ApiOkResponse({ type: ApprovalListDto })
  list(@CurrentUser() actor: RequestUser, @Query() q: ApprovalQueryDto): Promise<ApprovalList> {
    return this.approvals.list(actor, q);
  }

  @Roles('super_admin')
  @Post(':id/approve')
  @HttpCode(200)
  @ApiOperation({ summary: 'Approve: runs the refund, extension, cancellation or removal' })
  @ApiOkResponse({ type: ApprovalDto })
  @ApiConflictResponse({
    description: 'APPROVAL_DECIDED, or SUBSCRIPTION_CHANGED (the request was closed instead)',
  })
  approve(
    @CurrentUser() actor: RequestUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() body: ApprovalDecisionDto,
    @Req() req: Request,
  ): Promise<Approval> {
    return this.approvals.approve(actor, id, body.note ?? null, clientInfo(req).ip);
  }

  @Roles('super_admin')
  @Post(':id/reject')
  @HttpCode(200)
  @ApiOperation({ summary: 'Reject the request' })
  @ApiOkResponse({ type: ApprovalDto })
  reject(
    @CurrentUser() actor: RequestUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() body: ApprovalDecisionDto,
    @Req() req: Request,
  ): Promise<Approval> {
    return this.approvals.reject(actor, id, body.note ?? null, clientInfo(req).ip);
  }
}
