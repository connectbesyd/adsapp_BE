-- A coupon or item removed by a manager (A-11) is marked, so the shop can't
-- switch it on or show it again (before, removal only set is_active / is_hidden,
-- which the shop's own edit could undo).
ALTER TABLE "items" ADD COLUMN "removed_at" TIMESTAMPTZ(3);
ALTER TABLE "coupons" ADD COLUMN "removed_at" TIMESTAMPTZ(3);

-- Mark earlier removals that are still in force (the shop hasn't undone them).
UPDATE "coupons" c
SET "removed_at" = l."created_at"
FROM "activity_logs" l
WHERE l."action" = 'content.remove'
  AND l."target_type" = 'coupon'
  AND l."target_id" = c."id"::text
  AND c."is_active" = false;

UPDATE "items" i
SET "removed_at" = l."created_at"
FROM "activity_logs" l
WHERE l."action" = 'content.remove'
  AND l."target_type" = 'item'
  AND l."target_id" = i."id"::text
  AND i."is_hidden" = true;
