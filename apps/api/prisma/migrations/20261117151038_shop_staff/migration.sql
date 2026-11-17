-- Shop staff logins (S-18): the owner is the shop admin; staff per plan via plans.max_staff.
-- AlterEnum
ALTER TYPE "user_role" ADD VALUE 'staff';

-- AlterTable
ALTER TABLE "plans" ADD COLUMN     "max_staff" INTEGER NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "shop_staff" (
    "id" UUID NOT NULL,
    "shop_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "added_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "shop_staff_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "shop_staff_user_id_key" ON "shop_staff"("user_id");

-- CreateIndex
CREATE INDEX "shop_staff_shop_id_idx" ON "shop_staff"("shop_id");

-- AddForeignKey
ALTER TABLE "shop_staff" ADD CONSTRAINT "shop_staff_shop_id_fkey" FOREIGN KEY ("shop_id") REFERENCES "shops"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "shop_staff" ADD CONSTRAINT "shop_staff_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "shop_staff" ADD CONSTRAINT "shop_staff_added_by_id_fkey" FOREIGN KEY ("added_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Hand-written (Prisma does not diff CHECK constraints)
ALTER TABLE "plans" ADD CONSTRAINT "plans_max_staff_chk" CHECK (max_staff >= 0);
