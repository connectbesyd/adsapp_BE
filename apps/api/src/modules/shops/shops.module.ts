import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { QueueName } from '@adsapp/shared';
import { AuthModule } from '../auth/auth.module';
import { PlacesModule } from '../places/places.module';
import { ShopController } from './shop.controller';
import { ShopLifecycleService } from './shop-lifecycle.service';
import { ShopMediaService } from './shop-media.service';
import { ShopProfileService } from './shop-profile.service';
import { StaffController } from './staff.controller';
import { StaffService } from './staff.service';

/** Shop registration, status and staff (S-02, S-03, S-18). Go-live runs in the worker. */
@Module({
  imports: [AuthModule, PlacesModule, BullModule.registerQueue({ name: QueueName.SHOPS })],
  controllers: [ShopController, StaffController],
  providers: [ShopProfileService, ShopLifecycleService, ShopMediaService, StaffService],
  exports: [StaffService],
})
export class ShopsModule {}
