-- Appointment queues (11 Dec 2026): a shop can run several token queues, one
-- per doctor, chair or bay, each with its own weekly sessions and numbers.
-- Every shop that already had appointment settings gets one queue ("Main")
-- holding its old schedule, and its saved sessions move into it.

-- Package limit: queues per shop (admin-set). Defaults for packages with
-- Appointments: 5 posts 1, Basic 3, Premium 5; 0 without Appointments.
ALTER TABLE "packages" ADD COLUMN "max_appointment_queues" INTEGER NOT NULL DEFAULT 0;
UPDATE "packages" p
SET "max_appointment_queues" = CASE pl."code" WHEN 'basic' THEN 3 WHEN 'premium' THEN 5 ELSE 1 END,
    "updated_at" = now()
FROM "plans" pl
WHERE pl."id" = p."plan_id" AND p."includes_appointments";

-- CreateTable
CREATE TABLE "appointment_queues" (
    "id" UUID NOT NULL,
    "shop_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "subtitle" TEXT,
    "schedule" JSONB NOT NULL,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "disabled_at" TIMESTAMPTZ(3),
    "archived_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "appointment_queues_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "appointment_queue_staff" (
    "queue_id" UUID NOT NULL,
    "staff_id" UUID NOT NULL,

    CONSTRAINT "appointment_queue_staff_pkey" PRIMARY KEY ("queue_id","staff_id")
);

CREATE INDEX "appointment_queues_shop_id_idx" ON "appointment_queues"("shop_id");
CREATE INDEX "appointment_queue_staff_staff_id_idx" ON "appointment_queue_staff"("staff_id");

ALTER TABLE "appointment_queues" ADD CONSTRAINT "appointment_queues_shop_id_fkey" FOREIGN KEY ("shop_id") REFERENCES "shops"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "appointment_queue_staff" ADD CONSTRAINT "appointment_queue_staff_queue_id_fkey" FOREIGN KEY ("queue_id") REFERENCES "appointment_queues"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "appointment_queue_staff" ADD CONSTRAINT "appointment_queue_staff_staff_id_fkey" FOREIGN KEY ("staff_id") REFERENCES "shop_staff"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- One queue per shop that had settings, with its schedule.
INSERT INTO "appointment_queues" ("id", "shop_id", "name", "schedule", "updated_at")
SELECT gen_random_uuid(), s."shop_id", 'Main', s."schedule", now()
FROM "appointment_settings" s;

-- Saved sessions of a shop without settings (shouldn't exist): an empty queue to hold them.
INSERT INTO "appointment_queues" ("id", "shop_id", "name", "schedule", "updated_at")
SELECT gen_random_uuid(), x."shop_id", 'Main',
       '{"mon":[],"tue":[],"wed":[],"thu":[],"fri":[],"sat":[],"sun":[]}'::jsonb, now()
FROM (SELECT DISTINCT "shop_id" FROM "appointment_sessions") x
WHERE NOT EXISTS (SELECT 1 FROM "appointment_queues" q WHERE q."shop_id" = x."shop_id");

-- A shop whose package allows no queue: its queue is switched off until it has one.
UPDATE "appointment_queues" q
SET "disabled_at" = now()
FROM "shops" s
LEFT JOIN "packages" p ON p."id" = s."package_id"
WHERE s."id" = q."shop_id" AND COALESCE(p."max_appointment_queues", 0) < 1;

-- Sessions belong to a queue; numbers and start times are unique per queue.
DROP INDEX "appointment_sessions_shop_id_starts_at_key";
ALTER TABLE "appointment_sessions" ADD COLUMN "queue_id" UUID;
UPDATE "appointment_sessions" x
SET "queue_id" = q."id"
FROM "appointment_queues" q
WHERE q."shop_id" = x."shop_id";
ALTER TABLE "appointment_sessions" ALTER COLUMN "queue_id" SET NOT NULL;
CREATE INDEX "appointment_sessions_queue_id_date_idx" ON "appointment_sessions"("queue_id", "date");
CREATE UNIQUE INDEX "appointment_sessions_queue_id_starts_at_key" ON "appointment_sessions"("queue_id", "starts_at");
ALTER TABLE "appointment_sessions" ADD CONSTRAINT "appointment_sessions_queue_id_fkey" FOREIGN KEY ("queue_id") REFERENCES "appointment_queues"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- The schedule now lives on the queue.
ALTER TABLE "appointment_settings" DROP COLUMN "schedule";
