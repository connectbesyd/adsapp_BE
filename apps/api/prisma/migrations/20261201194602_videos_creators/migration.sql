-- CreateEnum
CREATE TYPE "video_platform" AS ENUM ('youtube');

-- CreateEnum
CREATE TYPE "video_status" AS ENUM ('live', 'hidden', 'removed', 'unavailable');

-- CreateEnum
CREATE TYPE "creator_application_status" AS ENUM ('pending', 'approved', 'rejected', 'withdrawn');

-- CreateEnum
CREATE TYPE "creator_status" AS ENUM ('active', 'revoked', 'blocked', 'deleted');

-- CreateEnum
CREATE TYPE "creator_code_status" AS ENUM ('active', 'off', 'replaced');

-- CreateEnum
CREATE TYPE "code_signup_status" AS ENUM ('waiting_for_phone', 'credited', 'refused', 'voided');

-- CreateEnum
CREATE TYPE "coin_reason" AS ENUM ('signup_bonus', 'voided', 'admin_adjustment');

-- CreateEnum
CREATE TYPE "reel_request_status" AS ENUM ('open', 'closed', 'removed');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "notification_type" ADD VALUE 'video_update';
ALTER TYPE "notification_type" ADD VALUE 'creator_update';
ALTER TYPE "notification_type" ADD VALUE 'coins_update';

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "report_reason" ADD VALUE 'not_my_video';
ALTER TYPE "report_reason" ADD VALUE 'copyright';
ALTER TYPE "report_reason" ADD VALUE 'unsafe_work';

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "report_target_type" ADD VALUE 'video';
ALTER TYPE "report_target_type" ADD VALUE 'reel_request';

-- AlterTable
ALTER TABLE "plans" ADD COLUMN     "max_shop_videos" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "users" ADD COLUMN     "can_post_videos" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "coin_balance" INTEGER NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "creator_videos" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "creator_id" UUID,
    "by_shop" BOOLEAN NOT NULL DEFAULT false,
    "shop_id" UUID,
    "platform" "video_platform" NOT NULL DEFAULT 'youtube',
    "external_id" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "thumbnail_url" TEXT,
    "channel_name" TEXT NOT NULL,
    "channel_handle" TEXT,
    "caption" TEXT,
    "location" geography(Point,4326),
    "place_name" TEXT NOT NULL,
    "area_id" UUID NOT NULL,
    "paid_partnership" BOOLEAN NOT NULL DEFAULT false,
    "hidden_by_owner" BOOLEAN NOT NULL DEFAULT false,
    "status" "video_status" NOT NULL DEFAULT 'live',
    "status_reason" TEXT,
    "checked_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "creator_videos_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "creator_applications" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "channel_handle" TEXT NOT NULL,
    "channel_url" TEXT NOT NULL,
    "subscribers" INTEGER NOT NULL,
    "screenshots" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "area_id" UUID NOT NULL,
    "category_ids" UUID[] DEFAULT ARRAY[]::UUID[],
    "bio" TEXT NOT NULL,
    "status" "creator_application_status" NOT NULL DEFAULT 'pending',
    "reject_reason" TEXT,
    "reviewed_by_id" UUID,
    "reviewed_at" TIMESTAMPTZ(3),
    "screenshots_deleted_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "creator_applications_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "creator_profiles" (
    "user_id" UUID NOT NULL,
    "channel_handle" TEXT,
    "channel_url" TEXT,
    "bio" TEXT NOT NULL,
    "area_id" UUID NOT NULL,
    "category_ids" UUID[] DEFAULT ARRAY[]::UUID[],
    "status" "creator_status" NOT NULL DEFAULT 'active',
    "status_reason" TEXT,
    "approved_by_id" UUID NOT NULL,
    "approved_at" TIMESTAMPTZ(3) NOT NULL,
    "points" INTEGER NOT NULL DEFAULT 0,
    "points_counted_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "creator_profiles_pkey" PRIMARY KEY ("user_id")
);

-- CreateTable
CREATE TABLE "creator_codes" (
    "id" UUID NOT NULL,
    "creator_id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "code_key" TEXT NOT NULL,
    "name_part" TEXT NOT NULL,
    "number" INTEGER NOT NULL,
    "day_letter" TEXT NOT NULL,
    "status" "creator_code_status" NOT NULL DEFAULT 'active',
    "signup_count" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "creator_codes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "code_signups" (
    "id" UUID NOT NULL,
    "code_id" UUID NOT NULL,
    "creator_id" UUID NOT NULL,
    "user_id" UUID,
    "coins" INTEGER NOT NULL DEFAULT 0,
    "phone_hash" TEXT,
    "signup_ip" TEXT,
    "signed_up_with" TEXT,
    "status" "code_signup_status" NOT NULL DEFAULT 'waiting_for_phone',
    "credited_at" TIMESTAMPTZ(3),
    "voided_by_id" UUID,
    "voided_at" TIMESTAMPTZ(3),
    "void_reason" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "code_signups_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "coin_transactions" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "amount" INTEGER NOT NULL,
    "reason" "coin_reason" NOT NULL,
    "ref_id" UUID,
    "description" TEXT NOT NULL,
    "balance_after" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "coin_transactions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "reel_requests" (
    "id" UUID NOT NULL,
    "shop_id" UUID NOT NULL,
    "title" TEXT NOT NULL,
    "details" TEXT NOT NULL,
    "creator_offer" TEXT,
    "images" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "category_ids" UUID[] DEFAULT ARRAY[]::UUID[],
    "ends_at" TIMESTAMPTZ(3) NOT NULL,
    "status" "reel_request_status" NOT NULL DEFAULT 'open',
    "status_reason" TEXT,
    "view_count" INTEGER NOT NULL DEFAULT 0,
    "contact_tap_count" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "reel_requests_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "creator_videos_location_idx" ON "creator_videos" USING GIST ("location");

-- CreateIndex
CREATE INDEX "creator_videos_status_created_at_idx" ON "creator_videos"("status", "created_at");

-- CreateIndex
CREATE INDEX "creator_videos_user_id_created_at_idx" ON "creator_videos"("user_id", "created_at");

-- CreateIndex
CREATE INDEX "creator_videos_shop_id_status_idx" ON "creator_videos"("shop_id", "status");

-- CreateIndex
CREATE INDEX "creator_videos_creator_id_status_idx" ON "creator_videos"("creator_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "creator_videos_platform_external_id_key" ON "creator_videos"("platform", "external_id");

-- CreateIndex
CREATE INDEX "creator_applications_status_created_at_idx" ON "creator_applications"("status", "created_at");

-- CreateIndex
CREATE INDEX "creator_applications_user_id_created_at_idx" ON "creator_applications"("user_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "creator_profiles_channel_handle_key" ON "creator_profiles"("channel_handle");

-- CreateIndex
CREATE INDEX "creator_profiles_status_area_id_points_idx" ON "creator_profiles"("status", "area_id", "points");

-- CreateIndex
CREATE UNIQUE INDEX "creator_codes_code_key_key" ON "creator_codes"("code_key");

-- CreateIndex
CREATE INDEX "creator_codes_creator_id_idx" ON "creator_codes"("creator_id");

-- CreateIndex
CREATE UNIQUE INDEX "code_signups_user_id_key" ON "code_signups"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "code_signups_phone_hash_key" ON "code_signups"("phone_hash");

-- CreateIndex
CREATE INDEX "code_signups_code_id_created_at_idx" ON "code_signups"("code_id", "created_at");

-- CreateIndex
CREATE INDEX "code_signups_creator_id_credited_at_idx" ON "code_signups"("creator_id", "credited_at");

-- CreateIndex
CREATE INDEX "code_signups_status_credited_at_idx" ON "code_signups"("status", "credited_at");

-- CreateIndex
CREATE INDEX "coin_transactions_user_id_created_at_idx" ON "coin_transactions"("user_id", "created_at");

-- CreateIndex
CREATE INDEX "reel_requests_status_ends_at_idx" ON "reel_requests"("status", "ends_at");

-- CreateIndex
CREATE INDEX "reel_requests_shop_id_status_idx" ON "reel_requests"("shop_id", "status");

-- AddForeignKey
ALTER TABLE "creator_videos" ADD CONSTRAINT "creator_videos_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "creator_videos" ADD CONSTRAINT "creator_videos_creator_id_fkey" FOREIGN KEY ("creator_id") REFERENCES "creator_profiles"("user_id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "creator_videos" ADD CONSTRAINT "creator_videos_shop_id_fkey" FOREIGN KEY ("shop_id") REFERENCES "shops"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "creator_videos" ADD CONSTRAINT "creator_videos_area_id_fkey" FOREIGN KEY ("area_id") REFERENCES "areas"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "creator_applications" ADD CONSTRAINT "creator_applications_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "creator_applications" ADD CONSTRAINT "creator_applications_area_id_fkey" FOREIGN KEY ("area_id") REFERENCES "areas"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "creator_profiles" ADD CONSTRAINT "creator_profiles_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "creator_profiles" ADD CONSTRAINT "creator_profiles_area_id_fkey" FOREIGN KEY ("area_id") REFERENCES "areas"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "creator_codes" ADD CONSTRAINT "creator_codes_creator_id_fkey" FOREIGN KEY ("creator_id") REFERENCES "creator_profiles"("user_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "code_signups" ADD CONSTRAINT "code_signups_code_id_fkey" FOREIGN KEY ("code_id") REFERENCES "creator_codes"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "code_signups" ADD CONSTRAINT "code_signups_creator_id_fkey" FOREIGN KEY ("creator_id") REFERENCES "creator_profiles"("user_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "code_signups" ADD CONSTRAINT "code_signups_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "coin_transactions" ADD CONSTRAINT "coin_transactions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reel_requests" ADD CONSTRAINT "reel_requests_shop_id_fkey" FOREIGN KEY ("shop_id") REFERENCES "shops"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ─── Hand-written ──────────────────────────────────────────────────

-- Video reports have no shop, like event reports.
ALTER TABLE "reports" DROP CONSTRAINT "reports_shop_chk";
ALTER TABLE "reports" ADD CONSTRAINT "reports_shop_chk"
  CHECK ("target_type"::text IN ('event', 'video') OR "shop_id" IS NOT NULL);

-- One waiting application per user; one active or switched-off code per creator.
CREATE UNIQUE INDEX "creator_applications_one_pending" ON "creator_applications"("user_id") WHERE "status" = 'pending';
CREATE UNIQUE INDEX "creator_codes_one_current" ON "creator_codes"("creator_id") WHERE "status" IN ('active', 'off');

ALTER TABLE "users" ADD CONSTRAINT "users_coin_balance_chk" CHECK ("coin_balance" >= 0);
ALTER TABLE "creator_applications" ADD CONSTRAINT "creator_applications_screenshots_chk"
  CHECK (cardinality("screenshots") <= 3);
ALTER TABLE "reel_requests" ADD CONSTRAINT "reel_requests_images_chk" CHECK (cardinality("images") <= 3);
ALTER TABLE "creator_videos" ADD CONSTRAINT "creator_videos_shop_video_chk"
  CHECK (NOT "by_shop" OR "shop_id" IS NOT NULL);

-- Shop videos per plan (S-20): Free 0, Basic 3, Premium 10 until the super admin changes them.
UPDATE "plans" SET "max_shop_videos" = 3, "updated_at" = now() WHERE "code" = 'basic';
UPDATE "plans" SET "max_shop_videos" = 10, "updated_at" = now() WHERE "code" = 'premium';
