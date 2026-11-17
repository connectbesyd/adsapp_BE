-- Saved locations (U-18): the map pin is required, address text optional (filled from the pin).
-- GSTIN is not collected from shops (product decision, 18 Nov 2026).
-- AlterTable
ALTER TABLE "addresses" ALTER COLUMN "line" DROP NOT NULL,
ALTER COLUMN "area" DROP NOT NULL,
ALTER COLUMN "location" SET NOT NULL;

-- AlterTable
ALTER TABLE "shops" DROP COLUMN "gstin";

