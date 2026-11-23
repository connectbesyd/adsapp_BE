-- AlterEnum
BEGIN;
CREATE TYPE "order_payment_method_new" AS ENUM ('on_delivery');
ALTER TABLE "orders" ALTER COLUMN "payment_method" TYPE "order_payment_method_new" USING ("payment_method"::text::"order_payment_method_new");
ALTER TYPE "order_payment_method" RENAME TO "order_payment_method_old";
ALTER TYPE "order_payment_method_new" RENAME TO "order_payment_method";
DROP TYPE "public"."order_payment_method_old";
COMMIT;

-- AlterEnum
BEGIN;
CREATE TYPE "order_status_new" AS ENUM ('placed', 'accepted', 'preparing', 'out_for_delivery', 'delivered', 'rejected', 'cancelled');
ALTER TABLE "public"."orders" ALTER COLUMN "status" DROP DEFAULT;
ALTER TABLE "orders" ALTER COLUMN "status" TYPE "order_status_new" USING ("status"::text::"order_status_new");
ALTER TABLE "order_status_events" ALTER COLUMN "status" TYPE "order_status_new" USING ("status"::text::"order_status_new");
ALTER TYPE "order_status" RENAME TO "order_status_old";
ALTER TYPE "order_status_new" RENAME TO "order_status";
DROP TYPE "public"."order_status_old";
ALTER TABLE "orders" ALTER COLUMN "status" SET DEFAULT 'placed';
COMMIT;

-- AlterTable
ALTER TABLE "orders" DROP COLUMN "fulfilment";

-- AlterTable
ALTER TABLE "plans" DROP COLUMN "pickup_orders";

-- AlterTable
ALTER TABLE "shops" DROP COLUMN "pickup_enabled",
ADD COLUMN     "delivery_addon_until" TIMESTAMPTZ(3),
ADD COLUMN     "delivery_hours" JSONB,
ADD COLUMN     "delivery_time_max" INTEGER,
ADD COLUMN     "delivery_time_min" INTEGER,
ADD COLUMN     "free_delivery_above" INTEGER;

-- DropEnum
DROP TYPE "fulfilment";

