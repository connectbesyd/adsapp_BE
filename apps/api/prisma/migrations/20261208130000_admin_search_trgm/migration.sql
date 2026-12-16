-- Admin search (audit LIM-19): "contains" filters are ILIKE '%…%', which a btree
-- index can't serve; trigram GIN indexes can. pg_trgm ships with PostgreSQL and
-- is allowed on DigitalOcean managed databases.
CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- CreateIndex
CREATE INDEX "shops_name_trgm_idx" ON "shops" USING GIN ("name" gin_trgm_ops);

-- CreateIndex
CREATE INDEX "shops_slug_trgm_idx" ON "shops" USING GIN ("slug" gin_trgm_ops);

-- CreateIndex
CREATE INDEX "users_name_trgm_idx" ON "users" USING GIN ("name" gin_trgm_ops);

-- CreateIndex
CREATE INDEX "users_phone_trgm_idx" ON "users" USING GIN ("phone" gin_trgm_ops);

-- CreateIndex
CREATE INDEX "users_email_trgm_idx" ON "users" USING GIN ("email" gin_trgm_ops);
