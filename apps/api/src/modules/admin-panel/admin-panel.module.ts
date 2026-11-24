import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { ModerationModule } from '../moderation/moderation.module';
import {
  AdminOverviewController,
  AdminPlacesController,
  AdminShopsController,
  AdminUsersController,
} from './admin-panel.controller';
import { AdminOverviewService } from './admin-overview.service';
import { AdminPlacesService } from './admin-places.service';
import { AdminShopsService } from './admin-shops.service';
import { AdminUsersService } from './admin-users.service';

/** Admin views: overview (A-03), shops (A-04, A-05), places (A-10), users (A-12), look-up (A-13). */
@Module({
  imports: [AuthModule, ModerationModule],
  controllers: [
    AdminOverviewController,
    AdminShopsController,
    AdminUsersController,
    AdminPlacesController,
  ],
  providers: [AdminOverviewService, AdminShopsService, AdminUsersService, AdminPlacesService],
})
export class AdminPanelModule {}
