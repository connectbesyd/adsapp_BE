-- The 15-minute stats rollup reads these tables by time window (audit P5).
-- Without these indexes every run scanned the whole table.

CREATE INDEX "coupon_claims_created_at_idx" ON "coupon_claims"("created_at");
CREATE INDEX "orders_created_at_idx" ON "orders"("created_at");
CREATE INDEX "follows_created_at_idx" ON "follows"("created_at");

-- Partial indexes: Prisma can't describe them, so they live only here.
-- Most claims are never redeemed; only redeemed rows are indexed.
CREATE INDEX "coupon_claims_redeemed_at_partial_idx" ON "coupon_claims"("redeemed_at")
  WHERE "redeemed_at" IS NOT NULL;
-- The rollup only looks for deliveries.
CREATE INDEX "order_status_events_delivered_created_at_idx" ON "order_status_events"("created_at")
  WHERE "status" = 'delivered';
