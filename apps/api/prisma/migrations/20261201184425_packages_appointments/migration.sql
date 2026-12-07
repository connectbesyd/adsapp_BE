-- CreateEnum
CREATE TYPE "appointment_window_mode" AS ENUM ('days', 'month_end');

-- CreateEnum
CREATE TYPE "appointment_status" AS ENUM ('pending', 'confirmed', 'rejected', 'cancelled', 'completed', 'no_show');

-- CreateEnum
CREATE TYPE "appointment_source" AS ENUM ('online', 'offline');

-- CreateEnum
CREATE TYPE "appointment_actor" AS ENUM ('customer', 'shop', 'system');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "notification_type" ADD VALUE 'new_appointment';
ALTER TYPE "notification_type" ADD VALUE 'appointment_update';

-- AlterTable
ALTER TABLE "notifications" ADD COLUMN     "appointment_id" UUID;

-- AlterTable
ALTER TABLE "shops" ADD COLUMN     "appointments_until" TIMESTAMPTZ(3);

-- AlterTable
ALTER TABLE "subscriptions" ADD COLUMN     "package_id" UUID;

-- CreateTable
CREATE TABLE "appointment_settings" (
    "shop_id" UUID NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "auto_approve" BOOLEAN NOT NULL DEFAULT true,
    "window_mode" "appointment_window_mode" NOT NULL DEFAULT 'days',
    "days_ahead" INTEGER NOT NULL DEFAULT 7,
    "schedule" JSONB NOT NULL,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "appointment_settings_pkey" PRIMARY KEY ("shop_id")
);

-- CreateTable
CREATE TABLE "appointment_sessions" (
    "id" UUID NOT NULL,
    "shop_id" UUID NOT NULL,
    "date" DATE NOT NULL,
    "starts_at" TIMESTAMPTZ(3) NOT NULL,
    "ends_at" TIMESTAMPTZ(3) NOT NULL,
    "minutes" INTEGER NOT NULL,
    "first_token" INTEGER NOT NULL,
    "token_count" INTEGER NOT NULL,
    "closed_at" TIMESTAMPTZ(3),
    "closed_reason" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "appointment_sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "appointments" (
    "id" UUID NOT NULL,
    "shop_id" UUID NOT NULL,
    "session_id" UUID NOT NULL,
    "user_id" UUID,
    "token_number" INTEGER NOT NULL,
    "is_extra" BOOLEAN NOT NULL DEFAULT false,
    "expected_at" TIMESTAMPTZ(3) NOT NULL,
    "customer_name" TEXT NOT NULL,
    "customer_phone" TEXT,
    "source" "appointment_source" NOT NULL,
    "status" "appointment_status" NOT NULL,
    "cancelled_by" "appointment_actor",
    "status_reason" TEXT,
    "created_by_id" UUID,
    "decided_by_id" UUID,
    "decided_at" TIMESTAMPTZ(3),
    "day_alert_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "appointments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "packages" (
    "id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "plan_id" UUID NOT NULL,
    "includes_appointments" BOOLEAN NOT NULL DEFAULT false,
    "includes_delivery" BOOLEAN NOT NULL DEFAULT false,
    "price_monthly" INTEGER NOT NULL DEFAULT 0,
    "razorpay_plan_id" TEXT,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "packages_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "appointment_sessions_shop_id_date_idx" ON "appointment_sessions"("shop_id", "date");

-- CreateIndex
CREATE UNIQUE INDEX "appointment_sessions_shop_id_starts_at_key" ON "appointment_sessions"("shop_id", "starts_at");

-- CreateIndex
CREATE INDEX "appointments_shop_id_expected_at_idx" ON "appointments"("shop_id", "expected_at");

-- CreateIndex
CREATE INDEX "appointments_user_id_expected_at_idx" ON "appointments"("user_id", "expected_at");

-- CreateIndex
CREATE INDEX "appointments_status_expected_at_idx" ON "appointments"("status", "expected_at");

-- CreateIndex
CREATE INDEX "appointments_session_id_idx" ON "appointments"("session_id");

-- CreateIndex
CREATE UNIQUE INDEX "packages_code_key" ON "packages"("code");

-- CreateIndex
CREATE UNIQUE INDEX "packages_razorpay_plan_id_key" ON "packages"("razorpay_plan_id");

-- CreateIndex
CREATE UNIQUE INDEX "packages_plan_id_includes_appointments_includes_delivery_key" ON "packages"("plan_id", "includes_appointments", "includes_delivery");

-- AddForeignKey
ALTER TABLE "appointment_settings" ADD CONSTRAINT "appointment_settings_shop_id_fkey" FOREIGN KEY ("shop_id") REFERENCES "shops"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "appointment_sessions" ADD CONSTRAINT "appointment_sessions_shop_id_fkey" FOREIGN KEY ("shop_id") REFERENCES "shops"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "appointments" ADD CONSTRAINT "appointments_shop_id_fkey" FOREIGN KEY ("shop_id") REFERENCES "shops"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "appointments" ADD CONSTRAINT "appointments_session_id_fkey" FOREIGN KEY ("session_id") REFERENCES "appointment_sessions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "appointments" ADD CONSTRAINT "appointments_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "packages" ADD CONSTRAINT "packages_plan_id_fkey" FOREIGN KEY ("plan_id") REFERENCES "plans"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_package_id_fkey" FOREIGN KEY ("package_id") REFERENCES "packages"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_appointment_id_fkey" FOREIGN KEY ("appointment_id") REFERENCES "appointments"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ─── Hand-written ──────────────────────────────────────────────────

-- A token number is held once per session by bookings that aren't cancelled or
-- rejected; a cancelled or rejected number is given out again.
CREATE UNIQUE INDEX "appointments_token_uniq" ON "appointments"("session_id", "is_extra", "token_number")
  WHERE "status" NOT IN ('cancelled', 'rejected');

ALTER TABLE "appointment_sessions"
  ADD CONSTRAINT "appointment_sessions_times_chk" CHECK ("ends_at" > "starts_at"),
  ADD CONSTRAINT "appointment_sessions_tokens_chk" CHECK ("minutes" > 0 AND "first_token" >= 1 AND "token_count" >= 1);
ALTER TABLE "appointments"
  ADD CONSTRAINT "appointments_token_chk" CHECK ("token_number" >= 1),
  -- Online bookings belong to a customer account; walk-ins may not.
  ADD CONSTRAINT "appointments_customer_chk" CHECK ("source" = 'offline' OR "user_id" IS NOT NULL);
ALTER TABLE "appointment_settings"
  ADD CONSTRAINT "appointment_settings_days_chk" CHECK ("days_ahead" BETWEEN 1 AND 30);
ALTER TABLE "packages"
  ADD CONSTRAINT "packages_price_chk" CHECK ("price_monthly" >= 0);

-- Basic: 10 live offer posts (was 20), unless an admin already changed it.
UPDATE "plans" SET "max_offers" = 10, "updated_at" = now() WHERE "code" = 'basic' AND "max_offers" = 20;

-- The seven packages; prices stay 0 until the super admin sets them (A-09).
INSERT INTO "packages" ("id", "code", "name", "plan_id", "includes_appointments", "includes_delivery", "sort_order", "updated_at")
SELECT gen_random_uuid(), v.code, v.name, p.id, v.appts, v.delivery, v.sort, now()
FROM (VALUES
  ('free', 'Free', 'free', false, false, 0),
  ('basic', 'Basic', 'basic', false, false, 10),
  ('basic_appointments', 'Basic + Appointments', 'basic', true, false, 11),
  ('basic_appointments_delivery', 'Basic + Appointments + Delivery', 'basic', true, true, 12),
  ('premium', 'Premium', 'premium', false, false, 20),
  ('premium_appointments', 'Premium + Appointments', 'premium', true, false, 21),
  ('premium_appointments_delivery', 'Premium + Appointments + Delivery', 'premium', true, true, 22)
) AS v(code, name, level, appts, delivery, sort)
JOIN "plans" p ON p."code" = v.level::"plan_code"
ON CONFLICT ("code") DO NOTHING;

-- Plan subscriptions made before packages are the plain level's package.
UPDATE "subscriptions" s SET "package_id" = pk."id"
FROM "packages" pk
WHERE s."kind" = 'plan' AND s."package_id" IS NULL AND s."plan_id" = pk."plan_id"
  AND pk."includes_appointments" = false AND pk."includes_delivery" = false;
