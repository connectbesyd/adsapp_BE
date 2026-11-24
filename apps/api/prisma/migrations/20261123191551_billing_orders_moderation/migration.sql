/*
  Warnings:

  - You are about to drop the column `delivery_addon_active` on the `subscriptions` table. All the data in the column will be lost.
  - You are about to drop the column `delivery_addon_razorpay_id` on the `subscriptions` table. All the data in the column will be lost.

*/
-- CreateEnum
CREATE TYPE "subscription_kind" AS ENUM ('plan', 'delivery_addon');

-- DropIndex
DROP INDEX "subscriptions_delivery_addon_razorpay_id_key";

-- DropIndex
DROP INDEX "subscriptions_shop_id_status_idx";

-- AlterTable
ALTER TABLE "coupons" ADD COLUMN     "notified_at" TIMESTAMPTZ(3);

-- AlterTable
ALTER TABLE "payments" ADD COLUMN     "period_end" TIMESTAMPTZ(3),
ADD COLUMN     "period_start" TIMESTAMPTZ(3);

-- AlterTable
ALTER TABLE "shops" ADD COLUMN     "auto_paused_at" TIMESTAMPTZ(3);

-- AlterTable
ALTER TABLE "subscriptions" DROP COLUMN "delivery_addon_active",
DROP COLUMN "delivery_addon_razorpay_id",
ADD COLUMN     "activated_at" TIMESTAMPTZ(3),
ADD COLUMN     "amount" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "kind" "subscription_kind" NOT NULL DEFAULT 'plan',
ADD COLUMN     "razorpay_plan_id" TEXT,
ALTER COLUMN "plan_id" DROP NOT NULL;

-- CreateIndex
CREATE INDEX "subscriptions_shop_id_kind_status_idx" ON "subscriptions"("shop_id", "kind", "status");

-- A plan subscription names its plan; the Delivery add-on subscription has none.
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_kind_plan_chk"
  CHECK (("kind" = 'plan') = ("plan_id" IS NOT NULL));
