// Demo data for local testing: `pnpm --filter api demo:data <shop-slug>`.
// Never in production. Fills one live shop with offer posts (with generated
// photos), coupon-only posts in all 5 coupon designs, store items with sizes,
// flavours and colours (`demo-items.ts`), local events around the shop, and a
// few follows and likes from the test customers (OTP_TEST_PHONES).
// Idempotent: every demo row has an id derived from the shop and its name, so
// a second run replaces the demo rows and leaves everything else alone.
//
// It writes rows directly (no API), so package limits are not checked: it
// prints how the demo coupons compare with the shop's package.

import { createHash } from 'node:crypto';
import path from 'node:path';
import { PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { PrismaPg } from '@prisma/adapter-pg';
import type { CouponDesign, MediaProfile } from '@adsapp/shared';
import { config as loadEnv } from 'dotenv';
import { PrismaClient } from '../generated/prisma/client';
import { imageVariantKey } from '../infra/storage/media-url';
import { processImage } from '../modules/media/image-processor';
import { DEMO_ITEMS, seedItems } from './demo-items';
import {
  type DemoEvent,
  type DemoPost,
  DEMO_EVENTS,
  DEMO_POSTS,
  type Palette,
  posterSvg,
} from './demo-content';

loadEnv({ path: path.resolve(process.cwd(), '.env'), quiet: true });
loadEnv({ path: path.resolve(process.cwd(), '../../.env'), quiet: true });

const DAY = 86_400_000;
/** Same as the media worker's IMMUTABLE_CACHE (media-process.service.ts). */
const IMMUTABLE_CACHE = 'public, max-age=31536000, immutable';

if (process.env.NODE_ENV === 'production') {
  console.error('demo:data never runs in production.');
  process.exit(1);
}

const prisma = new PrismaClient({
  adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }),
});
const bucket = process.env.S3_BUCKET!;
const s3 = new S3Client({
  endpoint: process.env.S3_ENDPOINT,
  region: process.env.S3_REGION,
  forcePathStyle: process.env.S3_FORCE_PATH_STYLE === 'true',
  requestChecksumCalculation: 'WHEN_REQUIRED',
  responseChecksumValidation: 'WHEN_REQUIRED',
  credentials: {
    accessKeyId: process.env.S3_ACCESS_KEY!,
    secretAccessKey: process.env.S3_SECRET_KEY!,
  },
});

/** A stable UUID for one demo row of one shop. */
function demoId(shopId: string, name: string): string {
  const h = createHash('sha1').update(`adsapp-demo:${shopId}:${name}`).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/** 4 PM (or `hour`) India time, `days` from today. */
function istAt(days: number, hour: number): Date {
  const ist = new Date(Date.now() + 330 * 60_000);
  ist.setUTCHours(hour, 0, 0, 0);
  return new Date(ist.getTime() - 330 * 60_000 + days * DAY);
}

/** Renders a poster, makes the profile's WebP sizes and stores them like the media worker. */
async function uploadPoster(
  key: string,
  profile: MediaProfile,
  lines: string[],
  sub: string,
  palette: Palette,
): Promise<string> {
  const { variants } = await processImage(
    Buffer.from(posterSvg(lines, sub, palette)),
    profile,
  ).catch(async () => {
    // librsvg hands sharp an SVG; convert it to PNG first if the build refuses SVG input.
    const sharp = (await import('sharp')).default;
    const png = await sharp(Buffer.from(posterSvg(lines, sub, palette)))
      .png()
      .toBuffer();
    return processImage(png, profile);
  });
  for (const v of variants) {
    await s3.send(
      new PutObjectCommand({
        Bucket: bucket,
        Key: imageVariantKey(key, v.size),
        Body: v.data,
        ContentType: 'image/webp',
        CacheControl: IMMUTABLE_CACHE,
        ACL: 'public-read',
      }),
    );
  }
  return key;
}

async function testCustomers(): Promise<string[]> {
  const phones = (process.env.OTP_TEST_PHONES ?? '').split(',').map((p) => `+91${p.trim()}`);
  const users = await prisma.user.findMany({
    where: { phone: { in: phones }, role: 'user', status: 'active' },
    select: { id: true },
  });
  return users.map((u) => u.id);
}

async function seedPost(shop: { id: string; name: string }, p: DemoPost): Promise<string> {
  const id = demoId(shop.id, `post:${p.title}`);
  const images: string[] = [];
  for (let i = 0; i < (p.photos ?? 0); i++) {
    const key = `shops/${shop.id}/poster/${demoId(shop.id, `photo:${p.title}:${i}`)}`;
    images.push(
      await uploadPoster(
        key,
        'poster',
        p.posterLines[i] ?? p.posterLines[0]!,
        shop.name,
        p.palette,
      ),
    );
  }
  const validFrom = new Date(Date.now() + (p.startsInDays ?? -1) * DAY);
  const validTo = new Date(Date.now() + p.endsInDays * DAY);
  await prisma.offer.deleteMany({ where: { id } });
  await prisma.offer.create({
    data: {
      id,
      shopId: shop.id,
      kind: p.kind,
      couponDesign: (p.couponDesign ?? 'classic') satisfies CouponDesign,
      title: p.title,
      images,
      discountType: p.discountType,
      discountValue: p.discountValue ?? null,
      buyQty: p.buyQty ?? null,
      getQty: p.getQty ?? null,
      terms: p.terms ?? null,
      validFrom,
      validTo,
      status: 'active',
      publishedAt: new Date(Date.now() - (p.ageHours ?? 2) * 3_600_000),
      // Seeded posts never send follower notifications.
      notifiedAt: new Date(),
      ...(p.coupon && {
        coupon: {
          create: {
            id: demoId(shop.id, `coupon:${p.title}`),
            shopId: shop.id,
            totalLimit: p.coupon,
            expiresAt: validTo,
            notifiedAt: new Date(),
          },
        },
      }),
    },
  });
  return id;
}

async function seedEvent(
  shop: { id: string; ownerId: string; lat: number; lng: number },
  customerId: string | undefined,
  e: DemoEvent,
): Promise<void> {
  const id = demoId(shop.id, `event:${e.title}`);
  const userId = e.byCustomer ? customerId : shop.ownerId;
  if (!userId) return;
  const key = `events/${userId}/${demoId(shop.id, `event-photo:${e.title}`)}`;
  await uploadPoster(key, 'event', e.posterLines, e.placeName, e.palette);
  await prisma.localEvent.deleteMany({ where: { id } });
  await prisma.localEvent.create({
    data: {
      id,
      userId,
      shopId: e.byCustomer ? null : shop.id,
      title: e.title,
      description: e.description,
      startsAt: istAt(e.inDays, e.startHour),
      endsAt: istAt(e.inDays + (e.days ?? 0), e.endHour),
      placeName: e.placeName,
      images: [key],
      status: 'live',
      wentLiveAt: new Date(Date.now() - 3_600_000),
    },
  });
  const lat = shop.lat + (e.offset?.[0] ?? 0);
  const lng = shop.lng + (e.offset?.[1] ?? 0);
  await prisma.$executeRaw`
    UPDATE local_events SET location = ST_SetSRID(ST_MakePoint(${lng}, ${lat}), 4326)::geography
    WHERE id = ${id}::uuid`;
}

async function main() {
  const slug = process.argv[2];
  if (!slug) throw new Error('Usage: pnpm --filter api demo:data <shop-slug>');
  const rows = await prisma.$queryRaw<
    {
      id: string;
      name: string;
      owner_id: string;
      lat: number;
      lng: number;
      max_coupons: number | null;
      takes_orders: boolean;
    }[]
  >`
    SELECT s.id, s.name, s.owner_id, ST_Y(s.location::geometry) AS lat, ST_X(s.location::geometry) AS lng,
      pk.max_coupons,
      (s.delivery_enabled AND COALESCE(s.delivery_addon_until > now(), false)) AS takes_orders
    FROM shops s LEFT JOIN packages pk ON pk.id = s.package_id
    WHERE s.slug = ${slug} AND s.status = 'live' AND s.location IS NOT NULL`;
  const shop = rows[0];
  if (!shop) throw new Error(`No live shop with a location has the slug "${slug}".`);
  const ctx = {
    id: shop.id,
    name: shop.name,
    ownerId: shop.owner_id,
    lat: shop.lat,
    lng: shop.lng,
  };

  const postIds: string[] = [];
  for (const p of DEMO_POSTS) postIds.push(await seedPost(ctx, p));
  await seedItems(prisma, shop.id, (name) => demoId(shop.id, name));
  const customers = await testCustomers();
  for (const e of DEMO_EVENTS) await seedEvent(ctx, customers[0], e);

  // Test customers follow the shop and like some posts; counts are recounted from the rows.
  await prisma.$transaction(async (tx) => {
    await tx.follow.createMany({
      data: customers.map((userId) => ({ userId, shopId: shop.id })),
      skipDuplicates: true,
    });
    await tx.offerLike.createMany({
      data: customers.flatMap((userId, u) =>
        postIds.filter((_, i) => (i + u) % 2 === 0).map((offerId) => ({ userId, offerId })),
      ),
      skipDuplicates: true,
    });
    await tx.$executeRaw`UPDATE shops SET follower_count = (SELECT count(*) FROM follows WHERE shop_id = ${shop.id}::uuid) WHERE id = ${shop.id}::uuid`;
    await tx.$executeRaw`UPDATE offers o SET like_count = (SELECT count(*) FROM offer_likes l WHERE l.offer_id = o.id) WHERE o.id = ANY(${postIds}::uuid[])`;
  });

  const coupons = DEMO_POSTS.filter((p) => p.coupon).length;
  console.log(
    `${shop.name}: ${DEMO_POSTS.length} posts (${DEMO_POSTS.filter((p) => p.kind === 'coupon').length} coupon-only), ${coupons} coupons, ${DEMO_ITEMS.length} items, ${DEMO_EVENTS.length} events, ${customers.length} test customers following.`,
  );
  if (!shop.takes_orders) {
    console.log(
      "Note: the shop doesn't take orders (no paid Delivery, or delivery off), so its items are hidden from customers.",
    );
  }
  if (shop.max_coupons != null && coupons > shop.max_coupons) {
    console.log(
      `Note: the shop's package allows ${shop.max_coupons} coupons switched on; the demo switches on ${coupons}. Turning on another coupon will say the limit is reached.`,
    );
  }
}

main()
  .catch((e: unknown) => {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
  })
  .finally(() => void prisma.$disconnect());
