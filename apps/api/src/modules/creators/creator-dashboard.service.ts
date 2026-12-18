import { HttpStatus, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  addDaysToDate,
  type CreatorDashboard,
  ErrorCode,
  indiaDate,
  indiaDayStart,
  type PublicCreator,
  type updateCreatorProfileSchema,
} from '@adsapp/shared';
import type { z } from 'zod';
import { AppError } from '../../common/errors/app-error';
import { SettingsService } from '../../common/settings/settings.service';
import type { Env } from '../../config/env.schema';
import { PrismaService } from '../../infra/prisma/prisma.service';
import { assertKnownPincode, placeRefs } from '../places/places.service';
import { requireCreator } from './creator-access';
import { inOrder } from './creator.mapper';

type UpdateProfile = z.output<typeof updateCreatorProfileSchema>;

const DAY = 86_400_000;

/**
 * The Creator dashboard (CR-03) and the public creator page (CR-04). The
 * dashboard shows the code (the sign-up link works once user codes are switched on),
 * points, the creator's position among active creators of the same home
 * district by points (ties share a position), code sign-ups (today, 30 days,
 * total, and those waiting for a phone), shops created with the code, a daily chart of both,
 * and live reels.
 */
@Injectable()
export class CreatorDashboardService {
  private readonly webUrl: string;

  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
    config: ConfigService<Env, true>,
  ) {
    this.webUrl = config.get('WEB_APP_URL', { infer: true }).replace(/\/+$/, '');
  }

  async dashboard(userId: string, days: number, now = new Date()): Promise<CreatorDashboard> {
    const s = await this.settings.get();
    const profile = await requireCreator(this.prisma, userId, s.creatorsEnabled);
    const today = indiaDate(now);
    const todayStart = indiaDayStart(today);
    const from = indiaDayStart(addDaysToDate(today, 1 - days));
    const credited = { creatorId: userId, status: 'credited' as const };
    // Shops count when their referral code is any of this creator's codes, old ones included.
    const keys = (
      await this.prisma.creatorCode.findMany({
        where: { creatorId: userId },
        select: { codeKey: true },
      })
    ).map((c) => c.codeKey);
    const [
      [user, home, categories, code, rank, todayCount, last30, total, waiting, perDay, reels],
      shops,
    ] = await Promise.all([
      Promise.all([
        this.prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { name: true } }),
        placeRefs(this.prisma, [profile.homePincode]).then((m) =>
          profile.homePincode ? (m.get(profile.homePincode) ?? null) : null,
        ),
        this.prisma.category.findMany({
          where: { id: { in: profile.categoryIds } },
          select: { id: true, name: true },
        }),
        this.prisma.creatorCode.findFirst({
          where: { creatorId: userId, status: { in: ['active', 'off'] } },
          select: { code: true, status: true },
        }),
        this.districtRank(profile.homePincode, profile.points),
        this.prisma.codeSignup.count({ where: { ...credited, creditedAt: { gte: todayStart } } }),
        this.prisma.codeSignup.count({
          where: { ...credited, creditedAt: { gte: new Date(now.getTime() - 30 * DAY) } },
        }),
        this.prisma.codeSignup.count({ where: credited }),
        this.prisma.codeSignup.count({ where: { creatorId: userId, status: 'waiting_for_phone' } }),
        this.prisma.$queryRaw<{ day: string; count: bigint }[]>`
          SELECT to_char(credited_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD') AS day, count(*) AS count
          FROM code_signups
          WHERE creator_id = ${userId}::uuid AND status = 'credited' AND credited_at >= ${from}
          GROUP BY 1`,
        this.prisma.creatorVideo.count({ where: { creatorId: userId, status: 'live' } }),
      ]),
      this.shopCounts(keys, todayStart, new Date(now.getTime() - 30 * DAY), from),
    ]);
    const counts = new Map(perDay.map((d) => [d.day, Number(d.count)]));
    const series = Array.from({ length: days }, (_, i) => {
      const date = addDaysToDate(today, i + 1 - days);
      return { date, count: counts.get(date) ?? 0, shops: shops.perDay.get(date) ?? 0 };
    });
    return {
      profile: {
        id: userId,
        name: user.name ?? profile.channelHandle ?? '',
        channelHandle: profile.channelHandle ?? '',
        channelUrl: profile.channelUrl ?? '',
        bio: profile.bio,
        home,
        categories: inOrder(profile.categoryIds, categories),
        approvedAt: profile.approvedAt.toISOString(),
      },
      // Shown even while user codes are closed: shops can type it at any time.
      code: code
        ? {
            code: code.code,
            link: `${this.webUrl}/c/${code.code}`,
            active: code.status === 'active',
            usersOpen: s.creatorCodesEnabled,
          }
        : null,
      points: profile.points,
      rank,
      signups: { today: todayCount, last30Days: last30, total, waiting },
      shops: shops.counts,
      series,
      liveReels: reels,
    };
  }

  /**
   * Shops whose referral code is one of the creator's code keys: today, last 30 days, total,
   * live now, and per India day since `from`. Served by shops(referral_code_key, created_at).
   */
  private async shopCounts(
    keys: string[],
    todayStart: Date,
    since30: Date,
    from: Date,
  ): Promise<{ counts: CreatorDashboard['shops']; perDay: Map<string, number> }> {
    if (keys.length === 0) {
      return { counts: { today: 0, last30Days: 0, total: 0, live: 0 }, perDay: new Map() };
    }
    const [[row], days] = await Promise.all([
      this.prisma.$queryRaw<{ today: bigint; last30: bigint; total: bigint; live: bigint }[]>`
        SELECT count(*) FILTER (WHERE created_at >= ${todayStart}) AS today,
               count(*) FILTER (WHERE created_at >= ${since30}) AS last30,
               count(*) AS total,
               count(*) FILTER (WHERE status = 'live') AS live
        FROM shops
        WHERE referral_code_key = ANY(${keys}::text[])`,
      this.prisma.$queryRaw<{ day: string; count: bigint }[]>`
        SELECT to_char(created_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD') AS day, count(*) AS count
        FROM shops
        WHERE referral_code_key = ANY(${keys}::text[]) AND created_at >= ${from}
        GROUP BY 1`,
    ]);
    return {
      counts: {
        today: Number(row?.today ?? 0),
        last30Days: Number(row?.last30 ?? 0),
        total: Number(row?.total ?? 0),
        live: Number(row?.live ?? 0),
      },
      perDay: new Map(days.map((d) => [d.day, Number(d.count)])),
    };
  }

  /**
   * Position among active creators whose home pincode is in the same district
   * (and state), by points; ties share it. Null without a home pincode.
   */
  private async districtRank(
    homePincode: string | null,
    points: number,
  ): Promise<CreatorDashboard['rank']> {
    if (!homePincode) return null;
    const [row] = await this.prisma.$queryRaw<{ district: string; ahead: bigint; total: bigint }[]>`
      SELECT me.district,
             COUNT(*) FILTER (WHERE cp.points > ${points}) AS ahead,
             COUNT(*) AS total
      FROM pincodes me
      JOIN pincodes pc ON pc.district = me.district AND pc.state = me.state
      JOIN creator_profiles cp ON cp.home_pincode = pc.pincode AND cp.status = 'active'
      WHERE me.pincode = ${homePincode}
      GROUP BY me.district`;
    if (!row) return null;
    return {
      position: Number(row.ahead) + 1,
      of: Math.max(Number(row.total), 1),
      district: row.district,
    };
  }

  /** Bio, home pincode and categories. The channel changes only through support. */
  async updateProfile(userId: string, input: UpdateProfile): Promise<CreatorDashboard> {
    const s = await this.settings.get();
    await requireCreator(this.prisma, userId, s.creatorsEnabled);
    await assertKnownPincode(this.prisma, input.homePincode, 'homePincode');
    const categories = await this.prisma.category.count({
      where: { id: { in: input.categoryIds } },
    });
    if (categories !== input.categoryIds.length) {
      throw new AppError(
        ErrorCode.VALIDATION_FAILED,
        'Pick your categories from the list.',
        HttpStatus.BAD_REQUEST,
        { issues: [{ path: 'categoryIds', message: 'Not found' }] },
      );
    }
    await this.prisma.creatorProfile.update({
      where: { userId },
      data: { bio: input.bio, homePincode: input.homePincode, categoryIds: input.categoryIds },
    });
    return this.dashboard(userId, 30);
  }

  /** An active creator's public page; anything else is NOT_FOUND. */
  async publicCreator(id: string): Promise<PublicCreator> {
    const { creatorsEnabled } = await this.settings.get();
    const profile = creatorsEnabled
      ? await this.prisma.creatorProfile.findFirst({
          where: { userId: id, status: 'active', user: { status: 'active' } },
          include: { user: { select: { name: true } } },
        })
      : null;
    if (!profile?.channelHandle) {
      throw new AppError(ErrorCode.NOT_FOUND, 'Creator not found.', HttpStatus.NOT_FOUND);
    }
    const [categories, homes] = await Promise.all([
      this.prisma.category.findMany({
        where: { id: { in: profile.categoryIds } },
        select: { id: true, name: true },
      }),
      placeRefs(this.prisma, [profile.homePincode]),
    ]);
    return {
      id,
      name: profile.user.name ?? profile.channelHandle,
      channelHandle: profile.channelHandle,
      channelUrl: profile.channelUrl ?? `https://www.youtube.com/${profile.channelHandle}`,
      bio: profile.bio,
      home: profile.homePincode ? (homes.get(profile.homePincode) ?? null) : null,
      categories: inOrder(profile.categoryIds, categories),
    };
  }
}
