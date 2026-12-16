import { HttpStatus } from '@nestjs/common';
import {
  type AdminBanner,
  bannerLimitFor,
  bannerState,
  ErrorCode,
  type Media,
  type OwnerBanner,
} from '@adsapp/shared';
import { AppError } from '../../common/errors/app-error';
import type { Prisma } from '../../generated/prisma/client';

type Url = (key: string) => Media;

export const ownerBannerSelect = {
  id: true,
  image: true,
  startsAt: true,
  endsAt: true,
  status: true,
  statusReason: true,
  reviewedAt: true,
  createdAt: true,
  offer: { select: { id: true, title: true } },
} satisfies Prisma.BannerSelect;

export const adminBannerSelect = {
  ...ownerBannerSelect,
  shop: {
    select: {
      id: true,
      name: true,
      slug: true,
      status: true,
      package: { select: { name: true, maxBanners: true, plan: { select: { code: true } } } },
    },
  },
  reviewedBy: { select: { id: true, name: true } },
} satisfies Prisma.BannerSelect;

type OwnerRow = Prisma.BannerGetPayload<{ select: typeof ownerBannerSelect }>;
type AdminRow = Prisma.BannerGetPayload<{ select: typeof adminBannerSelect }>;

export function toOwnerBanner(row: OwnerRow, url: Url, now = new Date()): OwnerBanner {
  return {
    id: row.id,
    image: url(row.image),
    offer: row.offer,
    startsAt: row.startsAt.toISOString(),
    endsAt: row.endsAt.toISOString(),
    status: row.status,
    state: bannerState(row, now),
    statusReason: row.statusReason,
    reviewedAt: row.reviewedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

export function toAdminBanner(row: AdminRow, url: Url, now = new Date()): AdminBanner {
  const pkg = row.shop.package;
  return {
    ...toOwnerBanner(row, url, now),
    shop: {
      id: row.shop.id,
      name: row.shop.name,
      slug: row.shop.slug,
      status: row.shop.status,
      packageName: pkg?.name ?? 'Free',
      premium: pkg ? bannerLimitFor(pkg.plan.code, pkg.maxBanners) > 0 : false,
    },
    reviewedBy: row.reviewedBy,
  };
}

export const bannerNotFound = () =>
  new AppError(ErrorCode.NOT_FOUND, 'Banner not found.', HttpStatus.NOT_FOUND);

export const bannerStateInvalid = (status: string, message: string) =>
  new AppError(ErrorCode.BANNER_STATE_INVALID, message, HttpStatus.CONFLICT, { status });

/** VALIDATION_FAILED on one field, like the zod filter's answer. */
export const bannerFieldInvalid = (path: string, message: string) =>
  new AppError(ErrorCode.VALIDATION_FAILED, message, HttpStatus.BAD_REQUEST, {
    issues: [{ path, message }],
  });
