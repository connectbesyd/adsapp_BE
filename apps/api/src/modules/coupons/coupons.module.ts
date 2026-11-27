import { Module } from '@nestjs/common';
import { EventsModule } from '../analytics/events.module';
import { ClaimsService } from './claims.service';
import { CouponsController, RedeemController } from './coupons.controller';
import { RedeemService } from './redeem.service';

/** Claim, wallet and redeem (U-14, U-15, S-13). */
@Module({
  imports: [EventsModule],
  controllers: [CouponsController, RedeemController],
  providers: [ClaimsService, RedeemService],
})
export class CouponsModule {}
