-- Scale limits before the Kerala launch (audit 7 Dec 2026).

-- LIM-13: the rollup writes rows only for shops and offers with activity, and
-- recounts the rows already written for that day, found by date.
CREATE INDEX "shop_daily_stats_date_idx" ON "shop_daily_stats"("date");
CREATE INDEX "offer_daily_stats_date_idx" ON "offer_daily_stats"("date");

-- PA-20: browse search is ILIKE '%q%' on shop names (indexed in
-- 20261208130000_admin_search_trgm), offer titles and item names. Trigram GIN
-- indexes serve it; pg_trgm is already installed by that migration.
CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE INDEX "offers_title_trgm_idx" ON "offers" USING GIN ("title" gin_trgm_ops);
CREATE INDEX "items_name_trgm_idx" ON "items" USING GIN ("name" gin_trgm_ops);

-- PA-24: "open now" is filtered in the browse SQL, before the 1,000-candidate
-- cut, not afterwards in code. Same rule as `isOpenAt` in
-- packages/shared/src/time.ts: India clock; closed on a weekly holiday; open
-- when the minute is inside one of the day's ranges (open <= m < close).
-- Timings that aren't an object (null, unreadable) count as closed.
CREATE OR REPLACE FUNCTION shop_open_at(timings jsonb, at timestamptz)
RETURNS boolean
LANGUAGE sql STABLE PARALLEL SAFE
AS $$
  WITH t AS (
    SELECT (ARRAY['mon','tue','wed','thu','fri','sat','sun'])
             [EXTRACT(ISODOW FROM at AT TIME ZONE 'Asia/Kolkata')::int] AS day,
           (EXTRACT(HOUR FROM at AT TIME ZONE 'Asia/Kolkata') * 60
             + EXTRACT(MINUTE FROM at AT TIME ZONE 'Asia/Kolkata'))::int AS m
  )
  SELECT CASE
    WHEN timings IS NULL OR jsonb_typeof(timings) <> 'object' THEN false
    WHEN jsonb_typeof(timings -> 'holidays') = 'array'
         AND (timings -> 'holidays') ? (SELECT day FROM t) THEN false
    WHEN jsonb_typeof(timings -> (SELECT day FROM t)) <> 'array' THEN false
    ELSE EXISTS (
      SELECT 1
      FROM jsonb_array_elements(timings -> (SELECT day FROM t)) r, t
      WHERE jsonb_typeof(r) = 'object'
        AND r ->> 'open' ~ '^\d{1,2}:\d{2}$' AND r ->> 'close' ~ '^\d{1,2}:\d{2}$'
        AND t.m >= split_part(r ->> 'open', ':', 1)::int * 60 + split_part(r ->> 'open', ':', 2)::int
        AND t.m <  split_part(r ->> 'close', ':', 1)::int * 60 + split_part(r ->> 'close', ':', 2)::int
    )
  END
$$;
