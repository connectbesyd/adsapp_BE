-- Packages carry their own limits and flags (A-09): posts, coupons, banners,
-- staff, shop videos, priority ranking, follower notifications, insights.
-- Plans become levels only (name and order). Adds the 5-post level (starter)
-- and Shop.package_id (the package whose limits apply; set by billing).

-- AlterEnum
ALTER TYPE "plan_code" ADD VALUE 'starter';

-- AlterTable
ALTER TABLE "packages" ADD COLUMN     "all_insights" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "max_banners" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "max_coupons" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "max_offers" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "max_shop_videos" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "max_staff" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "notify_followers" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "priority_ranking" BOOLEAN NOT NULL DEFAULT false;

-- Each existing package starts with the limits of its level, before the plan columns go.
UPDATE "packages" p SET
  "max_offers" = pl."max_offers",
  "max_coupons" = pl."max_coupons",
  "max_banners" = pl."max_banners",
  "max_staff" = pl."max_staff",
  "max_shop_videos" = pl."max_shop_videos",
  "priority_ranking" = pl."priority_ranking",
  "notify_followers" = pl."notify_followers",
  "all_insights" = pl."all_insights"
FROM "plans" pl
WHERE pl."id" = p."plan_id";

-- DropIndex
DROP INDEX "plans_razorpay_plan_id_key";

-- AlterTable
ALTER TABLE "plans" DROP COLUMN "all_insights",
DROP COLUMN "delivery_addon_allowed",
DROP COLUMN "is_active",
DROP COLUMN "max_banners",
DROP COLUMN "max_coupons",
DROP COLUMN "max_offers",
DROP COLUMN "max_shop_videos",
DROP COLUMN "max_staff",
DROP COLUMN "notify_followers",
DROP COLUMN "price_monthly",
DROP COLUMN "priority_ranking",
DROP COLUMN "razorpay_plan_id";

-- AlterTable
ALTER TABLE "shops" ADD COLUMN     "package_id" UUID;

-- AddForeignKey
ALTER TABLE "shops" ADD CONSTRAINT "shops_package_id_fkey" FOREIGN KEY ("package_id") REFERENCES "packages"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Each shop gets the package of the subscription giving its plan now, else
-- the plain package of its level. BillingSyncService keeps it right from here.
UPDATE "shops" s SET "package_id" = COALESCE(
  (SELECT sub."package_id" FROM "subscriptions" sub
    WHERE sub."shop_id" = s."id" AND sub."kind" = 'plan' AND sub."package_id" IS NOT NULL
      AND sub."status" IN ('active', 'past_due', 'cancelled')
      AND sub."current_period_end" > now()
    ORDER BY sub."current_period_end" DESC LIMIT 1),
  (SELECT p."id" FROM "packages" p WHERE p."code" = s."plan_code"::text)
);
