-- Hand-written (Prisma does not model CHECK constraints).
-- Staff logins (S-18) are shop-only accounts with a login ID and password:
-- they need no contact, and must never have one, so customer phone, email or
-- Google login can never reach them and adding staff can never be tied to
-- someone's own account. Every other account still needs a phone or email
-- unless it was deleted (DPDP erasure).
ALTER TABLE "users" DROP CONSTRAINT "users_contact_chk";
ALTER TABLE "users" ADD CONSTRAINT "users_contact_chk"
  CHECK (phone IS NOT NULL OR email IS NOT NULL OR status = 'deleted' OR role = 'staff');
ALTER TABLE "users" ADD CONSTRAINT "users_staff_no_contact_chk"
  CHECK (role <> 'staff' OR (phone IS NULL AND email IS NULL AND google_sub IS NULL));
