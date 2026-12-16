-- AlterTable
ALTER TABLE "shops" ADD COLUMN     "referral_code" TEXT;

-- CreateIndex
CREATE INDEX "shops_referral_code_idx" ON "shops"("referral_code");
