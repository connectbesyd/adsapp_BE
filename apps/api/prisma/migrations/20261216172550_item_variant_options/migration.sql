-- AlterTable
ALTER TABLE "item_variants" ADD COLUMN     "options" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- AlterTable
ALTER TABLE "items" ADD COLUMN     "option_names" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- Sizes made before 16 Dec 2026 become one attribute called "Size".
UPDATE "item_variants" SET "options" = ARRAY["label"] WHERE cardinality("options") = 0;
UPDATE "items" i SET "option_names" = ARRAY['Size']
WHERE cardinality(i."option_names") = 0
  AND EXISTS (SELECT 1 FROM "item_variants" v WHERE v."item_id" = i."id");
