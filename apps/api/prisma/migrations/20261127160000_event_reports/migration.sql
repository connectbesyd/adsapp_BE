-- Event reports and moderation (PRD v1.2: U-33, A-11b; rule 8). Reports on an
-- event have no shop and are grouped by event in their own queue. Reports
-- never pause or remove anything by themselves; a manager decides, and can
-- also stop a poster from posting events.


-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "report_reason" ADD VALUE 'spam';
ALTER TYPE "report_reason" ADD VALUE 'misleading';
ALTER TYPE "report_reason" ADD VALUE 'wrong_place_or_date';

-- AlterEnum
ALTER TYPE "report_target_type" ADD VALUE 'event';

-- AlterTable
ALTER TABLE "reports" ALTER COLUMN "shop_id" DROP NOT NULL;

-- AlterTable
ALTER TABLE "users" ADD COLUMN     "can_post_events" BOOLEAN NOT NULL DEFAULT true;

-- CreateIndex
CREATE INDEX "reports_target_type_target_id_status_idx" ON "reports"("target_type", "target_id", "status");


-- Only event reports may be without a shop. (target_type is compared as text:
-- the enum value added above can't be used as an enum literal in the same
-- transaction.)
ALTER TABLE "reports" ADD CONSTRAINT "reports_shop_chk"
  CHECK ("target_type"::text = 'event' OR "shop_id" IS NOT NULL);
