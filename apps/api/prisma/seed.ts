// Seed script — run with `pnpm db:seed`. Idempotent: safe to run again.
// Creates the reference data the shop wizard needs: categories, a pilot
// city/area and the three plans. Shops come from the API (owner sign-up).
//
// The categories, pilot area and paid-plan prices are DEVELOPMENT PLACEHOLDERS
// until the company confirms them (PRD §14 "Company decisions by day 3").
// In staging/production they are managed from the admin panel (A-10).

import path from 'node:path';
import { PrismaPg } from '@prisma/adapter-pg';
import { DEFAULT_MAX_STAFF } from '@adsapp/shared';
import { config as loadEnv } from 'dotenv';
import { PrismaClient } from '../src/generated/prisma/client';

loadEnv({ path: path.resolve(process.cwd(), '.env'), quiet: true });
loadEnv({ path: path.resolve(process.cwd(), '../../.env'), quiet: true });

const prisma = new PrismaClient({
  adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }),
});

const CATEGORIES: [slug: string, name: string, icon: string][] = [
  ['grocery', 'Grocery & Supermarket', 'shopping-basket'],
  ['restaurant', 'Restaurants & Cafés', 'utensils'],
  ['bakery', 'Bakery & Sweets', 'cake'],
  ['fashion', 'Fashion & Clothing', 'shirt'],
  ['footwear', 'Footwear', 'footprints'],
  ['electronics', 'Mobiles & Electronics', 'smartphone'],
  ['beauty', 'Beauty & Salon', 'sparkles'],
  ['pharmacy', 'Pharmacy & Health', 'pill'],
  ['home', 'Home & Furniture', 'sofa'],
  ['jewellery', 'Jewellery', 'gem'],
  ['stationery', 'Books & Stationery', 'book-open'],
  ['services', 'Services & Repairs', 'wrench'],
];

/** Placeholder pilot area: Kakkanad, Kochi (5 km circle). */
const PILOT = {
  city: { name: 'Kochi', state: 'Kerala' },
  area: { name: 'Kakkanad', slug: 'kochi-kakkanad', lat: 10.0159, lng: 76.3419, radiusM: 5000 },
};

/** PRD §4 limits. Paid-plan prices are 0 until the company sets them (admin-editable). */
const PLANS = [
  {
    code: 'free',
    name: 'Free',
    priceMonthly: 0,
    maxOfferItems: 0,
    maxCoupons: 0,
    maxBanners: 0,
    pickupOrders: false,
    deliveryAddonAllowed: false,
    priorityRanking: false,
    notifyFollowers: false,
    allInsights: false,
    sortOrder: 0,
  },
  {
    code: 'basic',
    name: 'Basic',
    priceMonthly: 0,
    maxOfferItems: 20,
    maxCoupons: 3,
    maxBanners: 0,
    pickupOrders: true,
    deliveryAddonAllowed: true,
    priorityRanking: false,
    notifyFollowers: true,
    allInsights: true,
    sortOrder: 1,
  },
  {
    code: 'premium',
    name: 'Premium',
    priceMonthly: 0,
    maxOfferItems: 80,
    maxCoupons: 3,
    maxBanners: 3,
    pickupOrders: true,
    deliveryAddonAllowed: true,
    priorityRanking: true,
    notifyFollowers: true,
    allInsights: true,
    sortOrder: 2,
  },
] as const;

async function main(): Promise<void> {
  for (const [i, [slug, name, icon]] of CATEGORIES.entries()) {
    await prisma.category.upsert({
      where: { slug },
      update: {},
      create: { slug, name, icon, sortOrder: i },
    });
  }

  const city = await prisma.city.upsert({
    where: { name_state: PILOT.city },
    update: {},
    create: PILOT.city,
  });
  const { lat, lng, radiusM, ...area } = PILOT.area;
  const pilot = await prisma.area.upsert({
    where: { slug: area.slug },
    update: {},
    create: { ...area, cityId: city.id, radiusM },
  });
  await prisma.$executeRaw`
    UPDATE areas SET centre = ST_SetSRID(ST_MakePoint(${lng}, ${lat}), 4326)::geography
    WHERE id = ${pilot.id}::uuid AND centre IS NULL`;

  for (const plan of PLANS) {
    await prisma.plan.upsert({
      where: { code: plan.code },
      update: {},
      create: { ...plan, maxStaff: DEFAULT_MAX_STAFF[plan.code] },
    });
  }

  console.log(
    `[seed] ${CATEGORIES.length} categories, pilot area ${PILOT.area.name}, ${PLANS.length} plans`,
  );
}

main()
  .catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => void prisma.$disconnect());
