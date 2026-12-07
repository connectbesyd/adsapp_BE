import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  Req,
  HttpStatus,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiConflictResponse,
  ApiForbiddenResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import {
  type AdminApplicationDetail,
  adminApplicationDetailSchema,
  type AdminApplicationPage,
  adminApplicationPageSchema,
  adminApplicationQuerySchema,
  type AdminCreator,
  type AdminCreatorPage,
  adminCreatorPageSchema,
  adminCreatorQuerySchema,
  adminCreatorSchema,
  approveCreatorSchema,
  type CreatorDashboard,
  ErrorCode,
  creatorApplicationInputSchema,
  creatorDashboardQuerySchema,
  creatorDashboardSchema,
  creatorReasonSchema,
  creatorUploadSchema,
  type MyCreator,
  myCreatorSchema,
  type PublicCreator,
  publicCreatorSchema,
  updateCreatorProfileSchema,
  type UploadTicket,
  uploadTicketSchema,
  type VideoList,
  videoListSchema,
} from '@adsapp/shared';
import type { Request } from 'express';
import { createZodDto } from 'nestjs-zod';
import { AppError } from '../../common/errors/app-error';
import { clientInfo } from '../../common/http/client-info';
import { CurrentUser, Public, type RequestUser, Roles } from '../auth/decorators';
import { VideosBrowseService } from '../videos/videos-browse.service';
import { CreatorAdminService } from './creator-admin.service';
import { CreatorApplicationsService } from './creator-applications.service';
import { CreatorDashboardService } from './creator-dashboard.service';

class MyCreatorDto extends createZodDto(myCreatorSchema) {}
class CreatorUploadDto extends createZodDto(creatorUploadSchema) {}
class UploadTicketDto extends createZodDto(uploadTicketSchema) {}
class ApplyDto extends createZodDto(creatorApplicationInputSchema) {}
class DashboardQueryDto extends createZodDto(creatorDashboardQuerySchema) {}
class DashboardDto extends createZodDto(creatorDashboardSchema) {}
class UpdateCreatorProfileDto extends createZodDto(updateCreatorProfileSchema) {}
class PublicCreatorDto extends createZodDto(publicCreatorSchema) {}
class VideoListDto extends createZodDto(videoListSchema) {}
class ApplicationQueryDto extends createZodDto(adminApplicationQuerySchema) {}
class ApplicationPageDto extends createZodDto(adminApplicationPageSchema) {}
class ApplicationDetailDto extends createZodDto(adminApplicationDetailSchema) {}
class ApproveDto extends createZodDto(approveCreatorSchema) {}
class ReasonDto extends createZodDto(creatorReasonSchema) {}
class CreatorQueryDto extends createZodDto(adminCreatorQuerySchema) {}
class CreatorPageDto extends createZodDto(adminCreatorPageSchema) {}
class AdminCreatorDto extends createZodDto(adminCreatorSchema) {}

const uuid = () => new ParseUUIDPipe();
const ip = (req: Request) => clientInfo(req).ip;

/** Becoming a creator (CR-01). Customer accounts only. */
@ApiTags('creators')
@ApiBearerAuth()
@Roles('user')
@Controller('me/creator')
export class MyCreatorController {
  constructor(private readonly applications: CreatorApplicationsService) {}

  @Get()
  @ApiOperation({ summary: 'Where I stand: none, pending, approved, rejected, revoked, blocked' })
  @ApiOkResponse({ type: MyCreatorDto })
  status(@CurrentUser() user: RequestUser): Promise<MyCreator> {
    return this.applications.status(user.id);
  }

  @Post('uploads')
  @ApiOperation({ summary: 'A private upload URL for one YouTube Studio screenshot' })
  @ApiOkResponse({ type: UploadTicketDto })
  upload(@CurrentUser() user: RequestUser, @Body() body: CreatorUploadDto): Promise<UploadTicket> {
    return this.applications.upload(user.id, body);
  }

  @Post('application')
  @ApiOperation({
    summary: 'Apply: channel, subscribers, 1–3 screenshots, home pincode, categories, bio',
  })
  @ApiOkResponse({ type: MyCreatorDto })
  @ApiConflictResponse({
    description:
      'CREATOR_APPLICATION_EXISTS, CREATOR_REAPPLY_WAIT { reapplyAt } or CHANNEL_ALREADY_CREATOR',
  })
  @ApiForbiddenResponse({ description: 'CREATOR_BLOCKED, or not a customer account' })
  apply(@CurrentUser() user: RequestUser, @Body() body: ApplyDto): Promise<MyCreator> {
    return this.applications.apply(user.id, body);
  }

  @Delete('application')
  @ApiOperation({ summary: 'Withdraw the waiting application' })
  @ApiOkResponse({ type: MyCreatorDto })
  withdraw(@CurrentUser() user: RequestUser): Promise<MyCreator> {
    return this.applications.withdraw(user.id);
  }
}

/** The Creator dashboard (CR-03). Approved creators only (CREATOR_REQUIRED). */
@ApiTags('creators')
@ApiBearerAuth()
@Roles('user')
@Controller('creator')
export class CreatorDashboardController {
  constructor(private readonly dashboard: CreatorDashboardService) {}

  @Get('dashboard')
  @ApiOperation({
    summary: 'Code and link, points, rank in my district, code sign-ups, daily chart, live reels',
  })
  @ApiOkResponse({ type: DashboardDto })
  get(@CurrentUser() user: RequestUser, @Query() q: DashboardQueryDto): Promise<CreatorDashboard> {
    return this.dashboard.dashboard(user.id, q.days);
  }

  @Put('profile')
  @ApiOperation({
    summary: 'Bio, home pincode and categories (the channel changes through support)',
  })
  @ApiOkResponse({ type: DashboardDto })
  update(
    @CurrentUser() user: RequestUser,
    @Body() body: UpdateCreatorProfileDto,
  ): Promise<CreatorDashboard> {
    return this.dashboard.updateProfile(user.id, body);
  }
}

/** Public creator pages (CR-04). */
@ApiTags('creators')
@Controller('creators')
export class PublicCreatorsController {
  constructor(
    private readonly dashboard: CreatorDashboardService,
    private readonly videos: VideosBrowseService,
  ) {}

  @Public()
  @Get(':id')
  @Header('Cache-Control', 'public, max-age=60')
  @ApiOkResponse({ type: PublicCreatorDto })
  get(@Param('id', uuid()) id: string): Promise<PublicCreator> {
    return this.dashboard.publicCreator(id);
  }

  @Public()
  @Get(':id/videos')
  @Header('Cache-Control', 'public, max-age=60')
  @ApiOperation({ summary: 'The creator’s live reels, newest first' })
  @ApiOkResponse({ type: VideoListDto })
  async reels(@Param('id', uuid()) id: string): Promise<VideoList> {
    await this.dashboard.publicCreator(id);
    return this.videos.ofCreator(id);
  }
}

/** Creator applications and the creators directory (CR-15, CR-16, CR-06). Managers and above. */
@ApiTags('admin / creators')
@ApiBearerAuth()
@Roles('super_admin', 'admin', 'manager')
@Controller('admin/creators')
export class AdminCreatorsController {
  constructor(private readonly admin: CreatorAdminService) {}

  @Get('applications')
  @ApiOperation({ summary: 'Applications by status, oldest first' })
  @ApiOkResponse({ type: ApplicationPageDto })
  applications(@Query() q: ApplicationQueryDto): Promise<AdminApplicationPage> {
    return this.admin.applications(q);
  }

  @Get('applications/:id')
  @ApiOperation({ summary: 'An application with 5-minute screenshot links and the proposed code' })
  @ApiOkResponse({ type: ApplicationDetailDto })
  application(@Param('id', uuid()) id: string): Promise<AdminApplicationDetail> {
    return this.admin.application(id);
  }

  @Post('applications/:id/approve')
  @HttpCode(200)
  @ApiOperation({ summary: 'Approve: the creator gets their code; `namePart` overrides its name' })
  @ApiOkResponse({ type: ApplicationDetailDto })
  approve(
    @CurrentUser() actor: RequestUser,
    @Param('id', uuid()) id: string,
    @Body() body: ApproveDto,
    @Req() req: Request,
  ): Promise<AdminApplicationDetail> {
    return this.admin.approve(actor.id, id, body.namePart, ip(req));
  }

  @Post('applications/:id/reject')
  @HttpCode(200)
  @ApiOperation({ summary: 'Reject with a reason the applicant sees' })
  @ApiOkResponse({ type: ApplicationDetailDto })
  reject(
    @CurrentUser() actor: RequestUser,
    @Param('id', uuid()) id: string,
    @Body() body: ReasonDto,
    @Req() req: Request,
  ): Promise<AdminApplicationDetail> {
    return this.admin.reject(actor.id, id, body.reason, ip(req));
  }

  @Get()
  @ApiOperation({ summary: 'Creators with code, points, sign-ups (7 and 30 days) and live reels' })
  @ApiOkResponse({ type: CreatorPageDto })
  creators(@Query() q: CreatorQueryDto): Promise<AdminCreatorPage> {
    return this.admin.creators(q);
  }

  @Get(':id')
  @ApiOkResponse({ type: AdminCreatorDto })
  creator(@Param('id', uuid()) id: string): Promise<AdminCreator> {
    return this.admin.creator(id);
  }

  @Post(':id/:action')
  @HttpCode(200)
  @ApiOperation({
    summary: 'revoke (code stops, reels leave the feed), block (also no re-applying) or restore',
  })
  @ApiOkResponse({ type: AdminCreatorDto })
  setStatus(
    @CurrentUser() actor: RequestUser,
    @Param('id', uuid()) id: string,
    @Param('action') action: string,
    @Body() body: ReasonDto,
    @Req() req: Request,
  ): Promise<AdminCreator> {
    return this.admin.setStatus(actor.id, id, statusAction(action), body.reason, ip(req));
  }

  @Post(':id/code/:action')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Code off, on, or replace with a new number (the old one stops at once)',
  })
  @ApiOkResponse({ type: AdminCreatorDto })
  code(
    @CurrentUser() actor: RequestUser,
    @Param('id', uuid()) id: string,
    @Param('action') action: string,
    @Body() body: ReasonDto,
    @Req() req: Request,
  ): Promise<AdminCreator> {
    return this.admin.codeAction(actor.id, id, codeAction(action), body.reason, ip(req));
  }
}

function statusAction(a: string): 'revoke' | 'block' | 'restore' {
  if (a === 'revoke' || a === 'block' || a === 'restore') return a;
  throw unknownAction();
}

function codeAction(a: string): 'off' | 'on' | 'replace' {
  if (a === 'off' || a === 'on' || a === 'replace') return a;
  throw unknownAction();
}

function unknownAction(): AppError {
  return new AppError(ErrorCode.NOT_FOUND, 'Unknown action.', HttpStatus.NOT_FOUND);
}
