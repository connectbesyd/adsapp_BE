-- Staff logins become shop-only accounts (S-18, security audit 21 Nov 2026):
-- login ID + password made by the owner, no phone or email, never linked to a
-- customer account.

-- Hand-written reset of the old staff data (dev-only so far). Old staff rows
-- were people's own accounts with role 'staff': end their sessions, give them
-- back the plain customer role, and drop the staff links. Owners add staff again.
UPDATE "sessions" SET "revoked_at" = now()
  WHERE "revoked_at" IS NULL
    AND "user_id" IN (SELECT "id" FROM "users" WHERE "role" = 'staff');
UPDATE "users" SET "role" = 'user' WHERE "role" = 'staff';
DELETE FROM "shop_staff";

-- AlterTable
ALTER TABLE "shop_staff"
  ADD COLUMN "login_id" TEXT NOT NULL,
  ADD COLUMN "password_hash" TEXT NOT NULL,
  ADD COLUMN "must_change_password" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN "failed_attempts" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "locked_until" TIMESTAMPTZ(3),
  ADD COLUMN "password_changed_at" TIMESTAMPTZ(3);

-- CreateIndex
CREATE UNIQUE INDEX "shop_staff_login_id_key" ON "shop_staff"("login_id");
