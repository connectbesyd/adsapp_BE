import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { JwtModule } from '@nestjs/jwt';
import { type Env } from '../../config/env.schema';
import { AdminAuthController } from './admin-auth.controller';
import { AdminAuthService } from './admin-auth.service';
import { TurnstileService } from './turnstile.service';
import { AuthSessionService } from './auth-session.service';
import { AuthController } from './auth.controller';
import { GoogleIdentityService } from './google/google-identity.service';
import { AuthGuard } from './guards/auth.guard';
import { RolesGuard } from './guards/roles.guard';
import { ShopAccessGuard } from './guards/shop-access.guard';
import { OtpSendGate } from './otp/otp-send-gate.service';
import { OtpSender } from './otp/otp-sender.service';
import { OtpService } from './otp/otp.service';
import { OwnerSignupController } from './owner-signup.controller';
import { OwnerSignupService } from './owner-signup.service';
import { StaffAuthController } from './staff-auth.controller';
import { StaffAuthService } from './staff-auth.service';
import { AuthCookies } from './tokens/auth-cookies';
import { TokenService } from './tokens/token.service';
import { UserAuthService } from './user-auth.service';

/**
 * Login for end users, shop owners, staff and admins, plus the global guards:
 * every route requires a valid access token unless marked @Public() or
 * @OptionalAuth(), @Roles(...) restricts by role, and @ShopAccess(permission)
 * gives the owner or a staff member access to their own shop.
 */
@Module({
  imports: [
    JwtModule.registerAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>) => ({
        secret: config.get('JWT_ACCESS_SECRET', { infer: true }),
        signOptions: { algorithm: 'HS256', issuer: 'adsapp' },
        verifyOptions: { algorithms: ['HS256'], issuer: 'adsapp' },
      }),
    }),
  ],
  controllers: [AuthController, OwnerSignupController, AdminAuthController, StaffAuthController],
  providers: [
    OtpService,
    OtpSender,
    OtpSendGate,
    GoogleIdentityService,
    TokenService,
    AuthCookies,
    AuthSessionService,
    UserAuthService,
    OwnerSignupService,
    AdminAuthService,
    TurnstileService,
    StaffAuthService,
    // Order matters: AuthGuard sets req.user; RolesGuard and ShopAccessGuard read it.
    { provide: APP_GUARD, useClass: AuthGuard },
    { provide: APP_GUARD, useClass: RolesGuard },
    { provide: APP_GUARD, useClass: ShopAccessGuard },
  ],
  exports: [TokenService, OtpService],
})
export class AuthModule {}
