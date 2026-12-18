-- Area banners go live without a manager's review (decided 18 Dec 2026).
-- Managers can still pause or remove a banner afterwards.

-- AlterTable
ALTER TABLE "banners" ALTER COLUMN "status" SET DEFAULT 'active';

-- Banners still waiting for review go live now (their dates decide when they show).
-- Rejected ones stay rejected: a manager turned them down; the owner's next edit makes them live.
UPDATE "banners" SET "status" = 'active' WHERE "status" = 'pending_review';
