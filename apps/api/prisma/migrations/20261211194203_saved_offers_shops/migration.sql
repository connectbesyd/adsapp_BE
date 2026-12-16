-- Saved offers and shops (U-39, decided 12 Dec 2026): a private bookmark
-- list per customer; no counts, shops are never told.

-- CreateTable
CREATE TABLE "saved_offers" (
    "user_id" UUID NOT NULL,
    "offer_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "saved_offers_pkey" PRIMARY KEY ("user_id","offer_id")
);

-- CreateTable
CREATE TABLE "saved_shops" (
    "user_id" UUID NOT NULL,
    "shop_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "saved_shops_pkey" PRIMARY KEY ("user_id","shop_id")
);

-- CreateIndex
CREATE INDEX "saved_offers_user_id_created_at_idx" ON "saved_offers"("user_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "saved_offers_offer_id_idx" ON "saved_offers"("offer_id");

-- CreateIndex
CREATE INDEX "saved_shops_user_id_created_at_idx" ON "saved_shops"("user_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "saved_shops_shop_id_idx" ON "saved_shops"("shop_id");

-- AddForeignKey
ALTER TABLE "saved_offers" ADD CONSTRAINT "saved_offers_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "saved_offers" ADD CONSTRAINT "saved_offers_offer_id_fkey" FOREIGN KEY ("offer_id") REFERENCES "offers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "saved_shops" ADD CONSTRAINT "saved_shops_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "saved_shops" ADD CONSTRAINT "saved_shops_shop_id_fkey" FOREIGN KEY ("shop_id") REFERENCES "shops"("id") ON DELETE CASCADE ON UPDATE CASCADE;
