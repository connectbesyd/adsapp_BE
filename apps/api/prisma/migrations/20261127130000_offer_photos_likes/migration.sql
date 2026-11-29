-- Offer posts like Instagram posts (PRD v1.2: S-08, U-05, U-19, U-29).
--
-- 1. Every offer has 1 to 3 photos instead of one optional poster. The old
--    poster becomes the first photo. The API requires at least one photo on
--    create, edit and publish; the database only caps it at 3, because drafts
--    saved before photos were required may still have none.
-- 2. Likes: one row per user per offer, and a like count on the offer that
--    changes in the same transaction.
-- 3. Shares are a new analytics event; daily totals get likes and shares.

-- AlterEnum
ALTER TYPE "shop_event_type" ADD VALUE 'share';

-- Offer photos: copy the poster across before dropping it.
ALTER TABLE "offers" ADD COLUMN "images" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN "like_count" INTEGER NOT NULL DEFAULT 0;

UPDATE "offers" SET "images" = ARRAY["poster"] WHERE "poster" IS NOT NULL;

ALTER TABLE "offers" DROP COLUMN "poster";

ALTER TABLE "offers" ADD CONSTRAINT "offers_images_max_chk"
  CHECK (COALESCE(cardinality("images"), 0) <= 3);
ALTER TABLE "offers" ADD CONSTRAINT "offers_like_count_chk" CHECK ("like_count" >= 0);

-- Daily totals
ALTER TABLE "offer_daily_stats" ADD COLUMN "likes" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN "shares" INTEGER NOT NULL DEFAULT 0;

ALTER TABLE "shop_daily_stats" ADD COLUMN "likes" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN "shares" INTEGER NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "offer_likes" (
    "user_id" UUID NOT NULL,
    "offer_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "offer_likes_pkey" PRIMARY KEY ("user_id","offer_id")
);

-- CreateIndex
CREATE INDEX "offer_likes_offer_id_created_at_idx" ON "offer_likes"("offer_id", "created_at");

-- CreateIndex
CREATE INDEX "offer_likes_created_at_idx" ON "offer_likes"("created_at");

-- AddForeignKey
ALTER TABLE "offer_likes" ADD CONSTRAINT "offer_likes_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "offer_likes" ADD CONSTRAINT "offer_likes_offer_id_fkey" FOREIGN KEY ("offer_id") REFERENCES "offers"("id") ON DELETE CASCADE ON UPDATE CASCADE;
