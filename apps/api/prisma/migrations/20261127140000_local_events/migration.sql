-- Paid local events (PRD v1.2: U-30 – U-33, A-11b). Any logged-in end user or
-- shop owner posts an event with 1 to 3 photos; it is a draft only the poster
-- sees until its payment is verified, then live until it ends. Managers pause
-- or remove events; reports never do (rule 8). "ended" is derived from
-- ends_at, so no job has to flip it.


-- CreateEnum
CREATE TYPE "local_event_status" AS ENUM ('draft', 'live', 'paused', 'removed');

-- CreateTable
CREATE TABLE "local_events" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "shop_id" UUID,
    "area_id" UUID,
    "title" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "starts_at" TIMESTAMPTZ(3) NOT NULL,
    "ends_at" TIMESTAMPTZ(3) NOT NULL,
    "location" geography(Point,4326),
    "place_name" TEXT NOT NULL,
    "images" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "status" "local_event_status" NOT NULL DEFAULT 'draft',
    "status_reason" TEXT,
    "like_count" INTEGER NOT NULL DEFAULT 0,
    "went_live_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "local_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "event_likes" (
    "user_id" UUID NOT NULL,
    "event_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "event_likes_pkey" PRIMARY KEY ("user_id","event_id")
);

-- CreateIndex
CREATE INDEX "local_events_location_idx" ON "local_events" USING GIST ("location");

-- CreateIndex
CREATE INDEX "local_events_status_ends_at_idx" ON "local_events"("status", "ends_at");

-- CreateIndex
CREATE INDEX "local_events_user_id_created_at_idx" ON "local_events"("user_id", "created_at");

-- CreateIndex
CREATE INDEX "local_events_shop_id_status_idx" ON "local_events"("shop_id", "status");

-- CreateIndex
CREATE INDEX "event_likes_event_id_idx" ON "event_likes"("event_id");

-- AddForeignKey
ALTER TABLE "local_events" ADD CONSTRAINT "local_events_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "local_events" ADD CONSTRAINT "local_events_shop_id_fkey" FOREIGN KEY ("shop_id") REFERENCES "shops"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "local_events" ADD CONSTRAINT "local_events_area_id_fkey" FOREIGN KEY ("area_id") REFERENCES "areas"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "event_likes" ADD CONSTRAINT "event_likes_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "event_likes" ADD CONSTRAINT "event_likes_event_id_fkey" FOREIGN KEY ("event_id") REFERENCES "local_events"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Checks the API also enforces.
ALTER TABLE "local_events" ADD CONSTRAINT "local_events_images_max_chk"
  CHECK (COALESCE(cardinality("images"), 0) <= 3);
ALTER TABLE "local_events" ADD CONSTRAINT "local_events_dates_chk" CHECK ("ends_at" > "starts_at");
ALTER TABLE "local_events" ADD CONSTRAINT "local_events_like_count_chk" CHECK ("like_count" >= 0);
-- Anything past a draft was paid for and went live.
ALTER TABLE "local_events" ADD CONSTRAINT "local_events_went_live_chk"
  CHECK ("status" = 'draft' OR "went_live_at" IS NOT NULL);
