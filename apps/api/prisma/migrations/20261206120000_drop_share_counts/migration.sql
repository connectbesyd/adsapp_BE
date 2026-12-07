-- Shares are not counted (decided 4 Dec 2026): Share only hands the link to
-- another app (U-19). Drop the daily share totals and the `share` event type.

ALTER TABLE "shop_daily_stats" DROP COLUMN "shares";
ALTER TABLE "offer_daily_stats" DROP COLUMN "shares";

-- Postgres can't drop an enum value: rebuild the type without it. Any old
-- share events go first (none are written since the flush stopped taking them).
DELETE FROM "shop_events" WHERE "type" = 'share';
ALTER TYPE "shop_event_type" RENAME TO "shop_event_type_old";
CREATE TYPE "shop_event_type" AS ENUM ('visit', 'offer_view', 'coupon_click', 'item_click', 'follow', 'claim', 'redeem', 'order');
ALTER TABLE "shop_events" ALTER COLUMN "type" TYPE "shop_event_type" USING ("type"::text::"shop_event_type");
DROP TYPE "shop_event_type_old";
