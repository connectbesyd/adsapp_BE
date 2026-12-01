-- Paying for event posts (PRD v1.2: U-31). An event payment is a Razorpay
-- one-time order paid by the poster, so it has a user and an event instead of
-- a shop. The event link is cleared if the poster deletes the event; the
-- payment record stays for GST. Shop payments keep their shop (RESTRICT).


-- AlterEnum
ALTER TYPE "notification_type" ADD VALUE 'event_update';

-- AlterEnum
ALTER TYPE "payment_purpose" ADD VALUE 'event';

-- AlterTable
ALTER TABLE "payments" ADD COLUMN     "event_id" UUID,
ADD COLUMN     "place_of_supply" TEXT,
ADD COLUMN     "user_id" UUID,
ALTER COLUMN "shop_id" DROP NOT NULL;

-- CreateIndex
CREATE INDEX "payments_user_id_created_at_idx" ON "payments"("user_id", "created_at");

-- CreateIndex
CREATE INDEX "payments_event_id_idx" ON "payments"("event_id");

-- CreateIndex
CREATE INDEX "payments_razorpay_order_id_idx" ON "payments"("razorpay_order_id");

-- AddForeignKey
ALTER TABLE "payments" ADD CONSTRAINT "payments_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payments" ADD CONSTRAINT "payments_event_id_fkey" FOREIGN KEY ("event_id") REFERENCES "local_events"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- Every payment has a payer: shop payments a shop, event payments a user.
-- (purpose is compared as text: the enum value added above can't be used as
-- an enum literal in the same transaction.)
ALTER TABLE "payments" ADD CONSTRAINT "payments_payer_chk" CHECK (
  ("purpose"::text = 'event' AND "user_id" IS NOT NULL)
  OR ("purpose"::text <> 'event' AND "shop_id" IS NOT NULL)
);
