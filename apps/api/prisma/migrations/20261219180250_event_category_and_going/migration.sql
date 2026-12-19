-- Event types and "I'm going" (19 Dec 2026). Existing events become 'other';
-- going_count always equals the event's event_goings rows.
-- CreateEnum
CREATE TYPE "local_event_category" AS ENUM ('contest', 'sale', 'workshop', 'music', 'festival', 'other');

-- AlterTable
ALTER TABLE "local_events" ADD COLUMN     "category" "local_event_category" NOT NULL DEFAULT 'other',
ADD COLUMN     "going_count" INTEGER NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "event_goings" (
    "user_id" UUID NOT NULL,
    "event_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "event_goings_pkey" PRIMARY KEY ("user_id","event_id")
);

-- CreateIndex
CREATE INDEX "event_goings_event_id_idx" ON "event_goings"("event_id");

-- AddForeignKey
ALTER TABLE "event_goings" ADD CONSTRAINT "event_goings_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "event_goings" ADD CONSTRAINT "event_goings_event_id_fkey" FOREIGN KEY ("event_id") REFERENCES "local_events"("id") ON DELETE CASCADE ON UPDATE CASCADE;
