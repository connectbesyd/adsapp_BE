-- "Continue with Google" for end users and shop owners: the Google account id.
-- AlterTable
ALTER TABLE "users" ADD COLUMN     "google_sub" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "users_google_sub_key" ON "users"("google_sub");
