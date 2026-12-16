-- AlterTable
ALTER TABLE "offers" ADD COLUMN     "purged_at" TIMESTAMPTZ(3);

-- AlterTable
ALTER TABLE "order_items" ADD COLUMN     "variant_id" UUID,
ADD COLUMN     "variant_label" TEXT;

-- CreateTable
CREATE TABLE "item_variants" (
    "id" UUID NOT NULL,
    "item_id" UUID NOT NULL,
    "label" TEXT NOT NULL,
    "price" INTEGER NOT NULL,
    "offer_price" INTEGER,
    "in_stock" BOOLEAN NOT NULL DEFAULT true,
    "sort_order" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "item_variants_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "item_variants_item_id_sort_order_idx" ON "item_variants"("item_id", "sort_order");

-- CreateIndex
CREATE INDEX "order_items_variant_id_idx" ON "order_items"("variant_id");

-- AddForeignKey
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_variant_id_fkey" FOREIGN KEY ("variant_id") REFERENCES "item_variants"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "item_variants" ADD CONSTRAINT "item_variants_item_id_fkey" FOREIGN KEY ("item_id") REFERENCES "items"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Prices are positive paise and an offer price is below the price (the API checks the same).
ALTER TABLE "item_variants" ADD CONSTRAINT "item_variants_price_chk"
  CHECK ("price" > 0 AND ("offer_price" IS NULL OR ("offer_price" > 0 AND "offer_price" < "price")));

-- The hourly post cleanup only looks at offers not cleaned up yet (decided 14 Dec 2026).
CREATE INDEX "offers_purge_due_idx" ON "offers"("valid_to") WHERE "purged_at" IS NULL;
