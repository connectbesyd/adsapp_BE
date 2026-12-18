-- Shops' referral codes count on the creator's dashboard when they are a creator code
-- (18 Dec 2026). The key is the code without dashes, like creator_codes.code_key.

-- AlterTable
ALTER TABLE "shops" ADD COLUMN "referral_code_key" TEXT;

-- Backfill: codes are already saved in upper case, letters, digits and dashes only.
UPDATE "shops" SET "referral_code_key" = replace("referral_code", '-', '') WHERE "referral_code" IS NOT NULL;

-- CreateIndex
CREATE INDEX "shops_referral_code_key_created_at_idx" ON "shops"("referral_code_key", "created_at");
