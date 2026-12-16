-- AlterTable
ALTER TABLE "shops" ADD COLUMN     "queue_packs" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "subscriptions" ADD COLUMN     "queue_packs" INTEGER NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "razorpay_plans" (
    "id" UUID NOT NULL,
    "key" TEXT NOT NULL,
    "razorpay_plan_id" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "razorpay_plans_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "razorpay_plans_key_key" ON "razorpay_plans"("key");

-- At most QUEUE_PACKS_MAX (3) packs of +5.
ALTER TABLE "shops" ADD CONSTRAINT "shops_queue_packs_chk" CHECK ("queue_packs" BETWEEN 0 AND 3);
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_queue_packs_chk" CHECK ("queue_packs" BETWEEN 0 AND 3);

-- New default queues (14 Dec 2026): Basic + Appointments 5 (was 3), Premium + Appointments 20 (was 5).
-- Only packages still on the old default; a value the super admin set is kept.
UPDATE "packages" p SET "max_appointment_queues" = 5
  FROM "plans" l
  WHERE l."id" = p."plan_id" AND l."code" = 'basic' AND p."includes_appointments" AND p."max_appointment_queues" = 3;
UPDATE "packages" p SET "max_appointment_queues" = 20
  FROM "plans" l
  WHERE l."id" = p."plan_id" AND l."code" = 'premium' AND p."includes_appointments" AND p."max_appointment_queues" = 5;

-- Queues switched off by the old, lower limit come back (the same rule as applyPackageQueueLimit).
WITH ranked AS (
  SELECT q."id",
         row_number() OVER (PARTITION BY q."shop_id" ORDER BY q."created_at", q."id") <= p."max_appointment_queues" AS keep
  FROM "appointment_queues" q
  JOIN "shops" s ON s."id" = q."shop_id"
  JOIN "packages" p ON p."id" = s."package_id"
  WHERE q."archived_at" IS NULL
)
UPDATE "appointment_queues" t SET "disabled_at" = NULL
  FROM ranked r
  WHERE t."id" = r."id" AND r.keep AND t."disabled_at" IS NOT NULL;
