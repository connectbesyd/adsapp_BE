-- Freeze who a GST invoice is billed to (REMAINING §3a). Shop invoices were
-- rendered from the shop's current name, address and state, so they could
-- change after they were issued. The buyer is now stored on the payment when
-- it is paid; place_of_supply (already set for events) is set for shops too,
-- from the state of the shop's pincode.

ALTER TABLE "payments"
  ADD COLUMN "buyer_name" TEXT,
  ADD COLUMN "buyer_contact" TEXT,
  ADD COLUMN "buyer_address" TEXT;

-- Invoices issued before this: freeze them as they render today.
UPDATE "payments" p SET
  "buyer_name" = s."name",
  "buyer_contact" = NULLIF(u."name", ''),
  "buyer_address" = NULLIF(concat_ws(', ',
    NULLIF(s."address_line", ''), pc."name", pc."district", s."pincode"), ''),
  "place_of_supply" = pc."state"
FROM "shops" s
JOIN "users" u ON u."id" = s."owner_id"
LEFT JOIN "pincodes" pc ON pc."pincode" = s."pincode"
WHERE p."shop_id" = s."id"
  AND p."purpose" <> 'event'
  AND p."invoice_number" IS NOT NULL;

UPDATE "payments" p SET "buyer_name" = COALESCE(NULLIF(u."name", ''), 'Adsapp customer')
FROM "users" u
WHERE p."user_id" = u."id"
  AND p."purpose" = 'event'
  AND p."invoice_number" IS NOT NULL;
