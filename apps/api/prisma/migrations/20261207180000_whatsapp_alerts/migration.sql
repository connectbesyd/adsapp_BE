-- CreateEnum
CREATE TYPE "whatsapp_credit_kind" AS ENUM ('recharge', 'message', 'refund', 'adjustment');

-- CreateEnum
CREATE TYPE "whatsapp_credit_source" AS ENUM ('plan', 'paid');

-- CreateEnum
CREATE TYPE "whatsapp_message_kind" AS ENUM ('order_alert');

-- CreateEnum
CREATE TYPE "whatsapp_message_status" AS ENUM ('queued', 'sent', 'delivered', 'read', 'failed', 'skipped');

-- AlterEnum
ALTER TYPE "payment_purpose" ADD VALUE 'whatsapp_recharge';

-- AlterTable
ALTER TABLE "packages" ADD COLUMN     "whatsapp_credits_monthly" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "payments" ADD COLUMN     "whatsapp_credits" INTEGER,
ADD COLUMN     "whatsapp_pack_id" UUID;

-- CreateTable
CREATE TABLE "shop_whatsapp" (
    "shop_id" UUID NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "alert_number" TEXT,
    "verified_at" TIMESTAMPTZ(3),
    "paid_credits" INTEGER NOT NULL DEFAULT 0,
    "plan_month" TEXT,
    "plan_used" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "shop_whatsapp_pkey" PRIMARY KEY ("shop_id")
);

-- CreateTable
CREATE TABLE "whatsapp_credit_entries" (
    "id" UUID NOT NULL,
    "shop_id" UUID NOT NULL,
    "kind" "whatsapp_credit_kind" NOT NULL,
    "source" "whatsapp_credit_source" NOT NULL,
    "credits" INTEGER NOT NULL,
    "paid_balance_after" INTEGER NOT NULL,
    "order_id" UUID,
    "payment_id" UUID,
    "message_id" UUID,
    "actor_id" UUID,
    "note" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "whatsapp_credit_entries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "whatsapp_messages" (
    "id" UUID NOT NULL,
    "shop_id" UUID NOT NULL,
    "order_id" UUID,
    "kind" "whatsapp_message_kind" NOT NULL,
    "to_number" TEXT NOT NULL,
    "status" "whatsapp_message_status" NOT NULL DEFAULT 'queued',
    "credit_source" "whatsapp_credit_source",
    "credit_month" TEXT,
    "provider_message_id" TEXT,
    "error" TEXT,
    "sent_at" TIMESTAMPTZ(3),
    "delivered_at" TIMESTAMPTZ(3),
    "read_at" TIMESTAMPTZ(3),
    "failed_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "whatsapp_messages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "whatsapp_packs" (
    "id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "credits" INTEGER NOT NULL,
    "price" INTEGER NOT NULL DEFAULT 0,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "whatsapp_packs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "whatsapp_credit_entries_shop_id_created_at_idx" ON "whatsapp_credit_entries"("shop_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "whatsapp_messages_provider_message_id_key" ON "whatsapp_messages"("provider_message_id");

-- CreateIndex
CREATE INDEX "whatsapp_messages_shop_id_created_at_idx" ON "whatsapp_messages"("shop_id", "created_at");

-- CreateIndex
CREATE INDEX "whatsapp_messages_status_created_at_idx" ON "whatsapp_messages"("status", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "whatsapp_messages_order_id_kind_key" ON "whatsapp_messages"("order_id", "kind");

-- CreateIndex
CREATE UNIQUE INDEX "whatsapp_packs_code_key" ON "whatsapp_packs"("code");

-- AddForeignKey
ALTER TABLE "payments" ADD CONSTRAINT "payments_whatsapp_pack_id_fkey" FOREIGN KEY ("whatsapp_pack_id") REFERENCES "whatsapp_packs"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "shop_whatsapp" ADD CONSTRAINT "shop_whatsapp_shop_id_fkey" FOREIGN KEY ("shop_id") REFERENCES "shops"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "whatsapp_credit_entries" ADD CONSTRAINT "whatsapp_credit_entries_shop_id_fkey" FOREIGN KEY ("shop_id") REFERENCES "shops"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "whatsapp_messages" ADD CONSTRAINT "whatsapp_messages_shop_id_fkey" FOREIGN KEY ("shop_id") REFERENCES "shops"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "whatsapp_messages" ADD CONSTRAINT "whatsapp_messages_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Balances never go below 0; a pack has credits.
ALTER TABLE "shop_whatsapp" ADD CONSTRAINT "shop_whatsapp_paid_credits_chk" CHECK ("paid_credits" >= 0);
ALTER TABLE "shop_whatsapp" ADD CONSTRAINT "shop_whatsapp_plan_used_chk" CHECK ("plan_used" >= 0);
ALTER TABLE "whatsapp_packs" ADD CONSTRAINT "whatsapp_packs_credits_chk" CHECK ("credits" > 0 AND "price" >= 0);
ALTER TABLE "packages" ADD CONSTRAINT "packages_whatsapp_credits_chk" CHECK ("whatsapp_credits_monthly" >= 0);

-- Default monthly allowance: 100 order alerts on packages with Delivery
-- (the super admin changes it per package).
UPDATE "packages" SET "whatsapp_credits_monthly" = 100 WHERE "includes_delivery" = true;

-- Starter packs. Price 0 = not on sale until the super admin sets a price.
INSERT INTO "whatsapp_packs" ("id", "code", "name", "credits", "price", "sort_order", "updated_at") VALUES
  (gen_random_uuid(), 'wa_100', '100 WhatsApp alerts', 100, 0, 1, CURRENT_TIMESTAMP),
  (gen_random_uuid(), 'wa_500', '500 WhatsApp alerts', 500, 0, 2, CURRENT_TIMESTAMP),
  (gen_random_uuid(), 'wa_2000', '2,000 WhatsApp alerts', 2000, 0, 3, CURRENT_TIMESTAMP);
