-- Raw analytics events, one table per month (PRD §11 data model: "Raw events,
-- partitioned by month"). The app still reads and writes "shop_events"; the
-- worker creates months ahead and drops whole months once they are older than
-- 90 days (src/modules/analytics/jobs/event-partitions.service.ts), so old
-- events are never deleted row by row. Months are UTC calendar months, named
-- shop_events_YYYY_MM. A partitioned table's primary key must contain the
-- partition column, hence (id, created_at).

CREATE TABLE "shop_events_new" (
    "id" BIGINT NOT NULL DEFAULT nextval('shop_events_id_seq'),
    "shop_id" UUID NOT NULL,
    "actor_key" TEXT NOT NULL,
    "type" "shop_event_type" NOT NULL,
    "ref_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
) PARTITION BY RANGE ("created_at");

-- One table for every month from the oldest event to 3 months ahead.
DO $$
DECLARE
  this_month timestamp := date_trunc('month', now() AT TIME ZONE 'UTC');
  m timestamp;
BEGIN
  SELECT LEAST(date_trunc('month', min("created_at") AT TIME ZONE 'UTC'), this_month)
    INTO m FROM "shop_events";
  m := COALESCE(m, this_month);
  WHILE m <= this_month + interval '3 months' LOOP
    EXECUTE format(
      'CREATE TABLE %I PARTITION OF "shop_events_new" FOR VALUES FROM (%L) TO (%L)',
      'shop_events_' || to_char(m, 'YYYY_MM'),
      m::text || '+00',
      (m + interval '1 month')::text || '+00'
    );
    m := m + interval '1 month';
  END LOOP;
END $$;

INSERT INTO "shop_events_new" ("id", "shop_id", "actor_key", "type", "ref_id", "created_at")
SELECT "id", "shop_id", "actor_key", "type", "ref_id", "created_at" FROM "shop_events";

-- Keep the id sequence: hand it to the new table before the old one goes.
ALTER SEQUENCE "shop_events_id_seq" OWNED BY "shop_events_new"."id";
DROP TABLE "shop_events";
ALTER TABLE "shop_events_new" RENAME TO "shop_events";

ALTER TABLE "shop_events" ADD CONSTRAINT "shop_events_pkey" PRIMARY KEY ("id", "created_at");
CREATE INDEX "shop_events_shop_id_created_at_idx" ON "shop_events"("shop_id", "created_at");
CREATE INDEX "shop_events_created_at_idx" ON "shop_events"("created_at");
ALTER TABLE "shop_events" ADD CONSTRAINT "shop_events_shop_id_fkey" FOREIGN KEY ("shop_id") REFERENCES "shops"("id") ON DELETE CASCADE ON UPDATE CASCADE;
