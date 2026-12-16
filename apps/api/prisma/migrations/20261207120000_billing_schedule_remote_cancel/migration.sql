-- Billing fixes before online payment (audit B2, B3, B4).
-- starts_at: a package bought to start later (downgrade at the end of the paid
-- month, or a resume), set once its checkout is authorised.
-- remote_cancel_pending: cancelled here, Razorpay not yet confirmed; the
-- worker retries the cancel.

ALTER TABLE "subscriptions"
  ADD COLUMN "starts_at" TIMESTAMPTZ(3),
  ADD COLUMN "remote_cancel_pending" BOOLEAN NOT NULL DEFAULT false;
