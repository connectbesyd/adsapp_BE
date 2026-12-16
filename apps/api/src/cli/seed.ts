// Seed script: `pnpm db:seed` locally; in the production image
// `node dist/cli/seed.js` (infra/deploy/README.md). Idempotent: safe to run again,
// and it never changes rows that already exist.
// Creates the reference data the shop wizard needs: categories, the plan
// levels and packages, and (outside production only) a few Kerala pincodes.
// Shops come from the API (owner sign-up).
//
// The categories and prices are DEVELOPMENT PLACEHOLDERS until the company
// confirms them (PRD §14). In staging/production they are managed from the
// admin panel (A-10). Real pincodes come from India Post's directory:
// `pnpm --filter api pincodes:import <csv>` (infra/deploy/README.md).

import path from 'node:path';
import { PrismaPg } from '@prisma/adapter-pg';
import { PACKAGE_DEFAULTS, PLAN_CODES, PLAN_LEVEL_NAMES } from '@adsapp/shared';
import { config as loadEnv } from 'dotenv';
import { PrismaClient } from '../generated/prisma/client';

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

/**
 * A few Kerala pincodes so the shop wizard works locally without the India
 * Post file. Development only; the import overwrites them with the real rows.
 */
const DEV_PINCODES: [pincode: string, name: string, district: string, lat: number, lng: number][] =
  [
    ['682030', 'Kakkanad', 'Ernakulam', 10.0159, 76.3419],
    ['682024', 'Edappally', 'Ernakulam', 10.0261, 76.3125],
    ['680001', 'Thrissur', 'Thrissur', 10.5276, 76.2144],
    ['673001', 'Kozhikode', 'Kozhikode', 11.2588, 75.7804],
    ['695001', 'Thiruvananthapuram', 'Thiruvananthapuram', 8.4875, 76.9525],
  ];

/** PRD §4 limits. Paid-plan prices are 0 until the company sets them (admin-editable). */
/** Plan levels: names and order only. Limits and prices live on the packages (A-09). */
const PLANS = PLAN_CODES.map((code, sortOrder) => ({
  code,
  name: PLAN_LEVEL_NAMES[code],
  sortOrder,
}));

async function main(): Promise<void> {
  for (const [i, [slug, name, icon]] of CATEGORIES.entries()) {
    await prisma.category.upsert({
      where: { slug },
      update: {},
      create: { slug, name, icon, sortOrder: i },
    });
  }

  const devPincodes = process.env.NODE_ENV !== 'production';
  if (devPincodes) {
    for (const [pincode, name, district, lat, lng] of DEV_PINCODES) {
      await prisma.$executeRaw`
        INSERT INTO pincodes (pincode, name, district, state, centre, updated_at)
        VALUES (${pincode}, ${name}, ${district}, 'Kerala',
                ST_SetSRID(ST_MakePoint(${lng}, ${lat}), 4326)::geography, now())
        ON CONFLICT (pincode) DO NOTHING`;
    }
  }

  for (const plan of PLANS) {
    await prisma.plan.upsert({
      where: { code: plan.code },
      update: {},
      create: plan,
    });
  }
  // Packages: a level plus Appointments and/or Delivery, each with its own limits
  // (PACKAGE_DEFAULTS). Prices stay 0, i.e. not on sale, until the super admin sets them.
  for (const pkg of PACKAGE_DEFAULTS) {
    const { planCode, ...data } = pkg;
    const plan = await prisma.plan.findUniqueOrThrow({ where: { code: planCode } });
    await prisma.package.upsert({
      where: { code: pkg.code },
      update: {},
      create: { ...data, planId: plan.id },
    });
  }

  console.log(
    `[seed] ${CATEGORIES.length} categories, ${PLANS.length} plan levels, ${PACKAGE_DEFAULTS.length} packages` +
      (devPincodes ? `, ${DEV_PINCODES.length} development pincodes` : ''),
  );
  if ((await prisma.pincode.count()) === 0) {
    console.warn(
      '[seed] No pincodes yet: shops can’t save a location until India Post’s directory is imported (pnpm --filter api pincodes:import <csv>).',
    );
  }
}

main()
  .catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => void prisma.$disconnect());
