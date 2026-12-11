-- Coupon-only posts (decided 10 Dec 2026): an offer row with kind = 'coupon'
-- has no photos; the app draws the coupon card.

-- CreateEnum
CREATE TYPE "offer_kind" AS ENUM ('offer', 'coupon');

-- AlterTable
ALTER TABLE "offers" ADD COLUMN "kind" "offer_kind" NOT NULL DEFAULT 'offer';

ALTER TABLE "offers" ADD CONSTRAINT "offers_coupon_no_images_chk"
  CHECK ("kind" = 'offer' OR cardinality("images") = 0);
