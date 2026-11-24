-- Shops are no longer paused automatically by reports; only a manager or above pauses a shop.
ALTER TABLE "shops" DROP COLUMN "auto_paused_at";
