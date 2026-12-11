-- Coupon card templates (decided 11 Dec 2026): the owner picks one of 5
-- designs the web app draws.

-- CreateEnum
CREATE TYPE "coupon_design" AS ENUM ('classic', 'festive', 'paper', 'gold', 'neon');

-- AlterTable
ALTER TABLE "offers" ADD COLUMN "coupon_design" "coupon_design" NOT NULL DEFAULT 'classic';
