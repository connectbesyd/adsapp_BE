import { Module } from '@nestjs/common';
import { APP_FILTER, APP_PIPE } from '@nestjs/core';
import { ZodValidationPipe } from 'nestjs-zod';
import { CommonModule } from './common/common.module';
import { HttpErrorFilter } from './common/errors/http-error.filter';
import { AppConfigModule } from './config/config.module';
import { HealthModule } from './health/health.module';
import { AlertsModule } from './infra/alerts/alerts.module';
import { MailModule } from './infra/mail/mail.module';
import { PrismaModule } from './infra/prisma/prisma.module';
import { QueueModule } from './infra/queue/queue.module';
import { RedisModule } from './infra/redis/redis.module';
import { StorageModule } from './infra/storage/storage.module';
import { AdminPanelModule } from './modules/admin-panel/admin-panel.module';
import { AdminsModule } from './modules/admins/admins.module';
import { AnalyticsModule } from './modules/analytics/analytics.module';
import { ApprovalsModule } from './modules/approvals/approvals.module';
import { AuthModule } from './modules/auth/auth.module';
import { BillingModule } from './modules/billing/billing.module';
import { BrowseModule } from './modules/browse/browse.module';
import { CatalogModule } from './modules/catalog/catalog.module';
import { CouponsModule } from './modules/coupons/coupons.module';
import { LikesModule } from './modules/likes/likes.module';
import { LocalEventsModule } from './modules/local-events/local-events.module';
import { ModerationModule } from './modules/moderation/moderation.module';
import { NotificationsModule } from './modules/notifications/notifications.module';
import { OrdersModule } from './modules/orders/orders.module';
import { PlacesModule } from './modules/places/places.module';
import { ProfileModule } from './modules/profile/profile.module';
import { ShopsModule } from './modules/shops/shops.module';
import { SupportModule } from './modules/support/support.module';

/** HTTP API. Domain modules from src/modules/* are added to `imports`. */
@Module({
  imports: [
    AppConfigModule,
    PrismaModule,
    RedisModule,
    QueueModule,
    MailModule,
    AlertsModule,
    StorageModule,
    CommonModule,
    HealthModule,
    AuthModule,
    AdminsModule,
    PlacesModule,
    ShopsModule,
    CatalogModule,
    CouponsModule,
    LikesModule,
    LocalEventsModule,
    BrowseModule,
    ProfileModule,
    NotificationsModule,
    AnalyticsModule,
    BillingModule,
    OrdersModule,
    ModerationModule,
    ApprovalsModule,
    AdminPanelModule,
    SupportModule,
  ],
  providers: [
    { provide: APP_PIPE, useClass: ZodValidationPipe },
    { provide: APP_FILTER, useClass: HttpErrorFilter },
  ],
})
export class AppModule {}
