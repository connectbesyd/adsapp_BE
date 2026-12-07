-- Places by pincode (decided 7 Dec 2026): no hand-drawn service areas.
-- Shops, events and videos can be anywhere in India; a "place" is a pincode
-- with live shops, named from India Post's directory (pincodes).

-- Creators: home area → home pincode. Rows from before take the pincode of a
-- shop in their old area (pre-launch data; any left null set it on their
-- dashboard).
ALTER TABLE "creator_applications" ADD COLUMN "home_pincode" TEXT;
ALTER TABLE "creator_profiles" ADD COLUMN "home_pincode" TEXT;

UPDATE "creator_applications" ca SET "home_pincode" = (
  SELECT s."pincode" FROM "shops" s
  WHERE s."area_id" = ca."area_id" AND s."pincode" IS NOT NULL
  ORDER BY s."created_at" LIMIT 1);
UPDATE "creator_profiles" cp SET "home_pincode" = (
  SELECT s."pincode" FROM "shops" s
  WHERE s."area_id" = cp."area_id" AND s."pincode" IS NOT NULL
  ORDER BY s."created_at" LIMIT 1);

-- DropForeignKey
ALTER TABLE "areas" DROP CONSTRAINT "areas_city_id_fkey";
ALTER TABLE "banners" DROP CONSTRAINT "banners_area_id_fkey";
ALTER TABLE "creator_applications" DROP CONSTRAINT "creator_applications_area_id_fkey";
ALTER TABLE "creator_profiles" DROP CONSTRAINT "creator_profiles_area_id_fkey";
ALTER TABLE "creator_videos" DROP CONSTRAINT "creator_videos_area_id_fkey";
ALTER TABLE "local_events" DROP CONSTRAINT "local_events_area_id_fkey";
ALTER TABLE "shops" DROP CONSTRAINT "shops_area_id_fkey";

-- DropIndex
DROP INDEX "banners_area_id_status_starts_at_ends_at_idx";
DROP INDEX "creator_profiles_status_area_id_points_idx";
DROP INDEX "shops_area_id_status_idx";

-- AlterTable
ALTER TABLE "banners" DROP COLUMN "area_id";
ALTER TABLE "creator_applications" DROP COLUMN "area_id";
ALTER TABLE "creator_profiles" DROP COLUMN "area_id";
ALTER TABLE "creator_videos" DROP COLUMN "area_id";
ALTER TABLE "local_events" DROP COLUMN "area_id";
ALTER TABLE "shops" DROP COLUMN "area_id",
ADD COLUMN     "pincode_suspect" BOOLEAN NOT NULL DEFAULT false;

-- DropTable
DROP TABLE "areas";
DROP TABLE "cities";

-- CreateTable
CREATE TABLE "pincodes" (
    "pincode" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "district" TEXT NOT NULL,
    "state" TEXT NOT NULL,
    "centre" geography(Point,4326),
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "pincodes_pkey" PRIMARY KEY ("pincode"),
    CONSTRAINT "pincodes_pincode_chk" CHECK ("pincode" ~ '^[1-9][0-9]{5}$')
);

-- CreateTable
CREATE TABLE "places" (
    "pincode" TEXT NOT NULL,
    "centre" geography(Point,4326) NOT NULL,
    "radius_km" INTEGER NOT NULL,
    "shop_count" INTEGER NOT NULL,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "places_pkey" PRIMARY KEY ("pincode"),
    CONSTRAINT "places_counts_chk" CHECK ("radius_km" > 0 AND "shop_count" > 0)
);

-- CreateIndex
CREATE INDEX "pincodes_centre_idx" ON "pincodes" USING GIST ("centre");
CREATE INDEX "pincodes_district_state_idx" ON "pincodes"("district", "state");
CREATE INDEX "places_centre_idx" ON "places" USING GIST ("centre");
CREATE INDEX "banners_status_ends_at_idx" ON "banners"("status", "ends_at");
CREATE INDEX "creator_profiles_status_home_pincode_points_idx" ON "creator_profiles"("status", "home_pincode", "points");
CREATE INDEX "shops_pincode_status_idx" ON "shops"("pincode", "status");
