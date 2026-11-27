import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { ActivityLogController } from './activity-log.controller';
import { ActivityLogService } from './activity-log.service';
import { AdminAccountsController, AdminSetupController } from './admin-accounts.controller';
import { AdminAccountsService } from './admin-accounts.service';
import { AdminSetupLinkService } from './admin-setup-link.service';

/** Admin accounts and the admin hierarchy (A-02), and the activity log (A-16). */
@Module({
  imports: [AuthModule],
  controllers: [AdminAccountsController, AdminSetupController, ActivityLogController],
  providers: [AdminAccountsService, AdminSetupLinkService, ActivityLogService],
})
export class AdminsModule {}
