-- The plan limit counts offer posts, not store items (PRD §4, S-05): Basic
-- can have 20 live offers (1 to 3 photos each), Premium 80, Free none. Store
-- items are only for shops that take delivery orders and are unlimited,
-- with or without an offer price. Same numbers, new meaning, so the column
-- is renamed and keeps its values; plans_limits_chk follows the rename.
ALTER TABLE "plans" RENAME COLUMN "max_offer_items" TO "max_offers";
