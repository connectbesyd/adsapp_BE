-- FSSAI number is not collected (product decision, 18 Nov 2026); is_food only existed to show that field.
-- AlterTable
ALTER TABLE "categories" DROP COLUMN "is_food";

-- AlterTable
ALTER TABLE "shops" DROP COLUMN "fssai_no";

