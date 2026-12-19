-- One coupon claim per phone (19 Dec 2026): an HMAC of the claimer's phone is
-- kept on the claim, also after the account is deleted, so deleting the
-- account and signing up again with the same phone can't claim twice.
-- Older claims stay NULL (NULLs never clash in a unique index).
ALTER TABLE "coupon_claims" ADD COLUMN "phone_hash" TEXT;

CREATE UNIQUE INDEX "coupon_claims_coupon_id_phone_hash_key" ON "coupon_claims"("coupon_id", "phone_hash");
