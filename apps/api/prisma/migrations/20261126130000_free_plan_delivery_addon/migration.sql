-- The Delivery add-on is separate from the plan (PRD §4): every plan can buy
-- it, Free included, so a Free shop with the add-on takes home-delivery orders.
-- The super admin can still switch it off per plan (A-09).
UPDATE "plans" SET "delivery_addon_allowed" = true WHERE "code" = 'free';
