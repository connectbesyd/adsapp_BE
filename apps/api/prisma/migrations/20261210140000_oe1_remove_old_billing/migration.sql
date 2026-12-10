-- OE-1 (audit 7 Dec 2026): remove what is left of the old Delivery add-on,
-- the admin lock columns nothing reads any more, and freeze invoice buyers.

-- Every subscription is a package now: the old check "kind = plan <=> plan set"
-- becomes plan_id NOT NULL (it also refers to the enum being replaced).
ALTER TABLE "subscriptions" DROP CONSTRAINT "subscriptions_kind_plan_chk";

-- AlterEnum
BEGIN;
CREATE TYPE "payment_purpose_new" AS ENUM ('subscription', 'banner', 'event', 'whatsapp_recharge');
ALTER TABLE "payments" ALTER COLUMN "purpose" TYPE "payment_purpose_new" USING ("purpose"::text::"payment_purpose_new");
ALTER TYPE "payment_purpose" RENAME TO "payment_purpose_old";
ALTER TYPE "payment_purpose_new" RENAME TO "payment_purpose";
DROP TYPE "public"."payment_purpose_old";
COMMIT;

-- AlterEnum
BEGIN;
CREATE TYPE "subscription_kind_new" AS ENUM ('plan');
ALTER TABLE "public"."subscriptions" ALTER COLUMN "kind" DROP DEFAULT;
ALTER TABLE "subscriptions" ALTER COLUMN "kind" TYPE "subscription_kind_new" USING ("kind"::text::"subscription_kind_new");
ALTER TYPE "subscription_kind" RENAME TO "subscription_kind_old";
ALTER TYPE "subscription_kind_new" RENAME TO "subscription_kind";
DROP TYPE "public"."subscription_kind_old";
ALTER TABLE "subscriptions" ALTER COLUMN "kind" SET DEFAULT 'plan';
COMMIT;

-- AlterTable
ALTER TABLE "subscriptions" ALTER COLUMN "plan_id" SET NOT NULL;

-- Wrong passwords of admins are counted in Valkey (ADMIN_LOCKOUT).
ALTER TABLE "admin_credentials" DROP COLUMN "failed_attempts",
DROP COLUMN "locked_until";

-- An issued invoice always carries its frozen buyer (rule 4, Billing); the
-- invoice page no longer falls back to the shop's live details.
ALTER TABLE "payments" ADD CONSTRAINT "payments_invoice_buyer_chk"
  CHECK ("invoice_number" IS NULL OR "buyer_name" IS NOT NULL);
