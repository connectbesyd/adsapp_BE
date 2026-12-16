-- AlterTable
ALTER TABLE "packages" ADD COLUMN     "max_items" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "max_orders_monthly" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "premium_badge" BOOLEAN NOT NULL DEFAULT false;

-- Package table of 13 Dec 2026 (rule 4). Prices are not touched.
-- New packages: Basic + Delivery and Premium + Delivery.
INSERT INTO "packages" ("id", "code", "name", "plan_id", "includes_appointments", "includes_delivery", "sort_order", "updated_at")
SELECT gen_random_uuid(), v.code, v.name, p.id, false, true, v.sort, now()
FROM (VALUES
  ('basic_delivery', 'Basic + Delivery', 'basic', 12),
  ('premium_delivery', 'Premium + Delivery', 'premium', 22)
) AS v(code, name, level, sort)
JOIN "plans" p ON p."code" = v.level::"plan_code"
ON CONFLICT DO NOTHING;

UPDATE "packages" SET "sort_order" = 13, "updated_at" = now() WHERE "code" = 'basic_appointments_delivery';
UPDATE "packages" SET "sort_order" = 23, "updated_at" = now() WHERE "code" = 'premium_appointments_delivery';

-- Level limits: Basic 15 posts / 10 coupons / 3 videos / 1 staff;
-- Premium 30 posts / 30 coupons / 3 banners / 10 videos / 3 staff, priority ranking and the Premium label.
UPDATE "packages" pk SET
  "max_offers" = 15, "max_coupons" = 10, "max_banners" = 0, "max_staff" = 1, "max_shop_videos" = 3,
  "priority_ranking" = false, "notify_followers" = true, "all_insights" = true, "premium_badge" = false,
  "updated_at" = now()
FROM "plans" pl WHERE pl."id" = pk."plan_id" AND pl."code" = 'basic';

UPDATE "packages" pk SET
  "max_offers" = 30, "max_coupons" = 30, "max_banners" = 3, "max_staff" = 3, "max_shop_videos" = 10,
  "priority_ranking" = true, "notify_followers" = true, "all_insights" = true, "premium_badge" = true,
  "updated_at" = now()
FROM "plans" pl WHERE pl."id" = pk."plan_id" AND pl."code" = 'premium';

-- Delivery: items and orders a month (Basic 50 / 1,000, Premium 100 / 2,000; the old 5-post
-- level like Basic), 100 WhatsApp alerts, 3 staff on Basic and Premium.
UPDATE "packages" pk SET
  "max_items" = CASE pl."code" WHEN 'premium' THEN 100 ELSE 50 END,
  "max_orders_monthly" = CASE pl."code" WHEN 'premium' THEN 2000 ELSE 1000 END,
  "whatsapp_credits_monthly" = CASE WHEN pk."whatsapp_credits_monthly" > 0 THEN pk."whatsapp_credits_monthly" ELSE 100 END,
  "max_staff" = CASE WHEN pl."code" IN ('basic', 'premium') THEN GREATEST(pk."max_staff", 3) ELSE pk."max_staff" END,
  "updated_at" = now()
FROM "plans" pl WHERE pl."id" = pk."plan_id" AND pk."includes_delivery";

-- Appointment queues for the new rows' siblings already exist; the new rows have no Appointments.

-- The 5-post packages are no longer sold; shops already on them keep them until they end.
UPDATE "packages" pk SET "is_active" = false, "updated_at" = now()
FROM "plans" pl WHERE pl."id" = pk."plan_id" AND pl."code" = 'starter';

-- Staff limits only went up here, so no staff login is disabled by this migration; logins an
-- earlier, lower limit disabled come back at the shop's next billing sync.
