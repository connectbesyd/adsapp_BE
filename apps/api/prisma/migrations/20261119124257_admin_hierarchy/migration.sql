-- AlterEnum
ALTER TYPE "user_role" ADD VALUE 'admin';

-- AlterTable
ALTER TABLE "admin_credentials" ADD COLUMN     "created_by_id" UUID,
ALTER COLUMN "password_hash" DROP NOT NULL,
ALTER COLUMN "password_changed_at" DROP NOT NULL,
ALTER COLUMN "password_changed_at" DROP DEFAULT;

-- CreateIndex
CREATE INDEX "admin_credentials_created_by_id_idx" ON "admin_credentials"("created_by_id");

-- AddForeignKey
ALTER TABLE "admin_credentials" ADD CONSTRAINT "admin_credentials_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Hand-written (Prisma does not model partial indexes):
-- at most one active super admin (A-02). Replacing one blocks the old row first.
CREATE UNIQUE INDEX "users_one_active_super_admin" ON "users" ("role")
  WHERE "role" = 'super_admin' AND "status" = 'active';
