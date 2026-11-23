/**
 * Creates the super admin, resets its password, or hands it over. There is
 * exactly one super admin, and only this script can make one (A-02). Every
 * other admin (admin, manager, support) is invited from the admin panel.
 *
 *   ADMIN_EMAIL=owner@adsapp.in ADMIN_PASSWORD='…' [ADMIN_NAME='…'] pnpm admin:create
 *       → creates the super admin, or resets its password if this is its email
 *   … ADMIN_REPLACE=yes pnpm admin:create
 *       → blocks the current super admin and makes ADMIN_EMAIL the super admin
 *
 * In the production image: `node dist/cli/create-admin.js` with the same variables.
 * Login then needs the password plus an OTP sent to ADMIN_EMAIL.
 */
import path from 'node:path';
import { emailSchema } from '@adsapp/shared';
import { PrismaPg } from '@prisma/adapter-pg';
import { config as loadEnv } from 'dotenv';
import { PrismaClient } from '../generated/prisma/client';
import { SuperAdminError, upsertSuperAdmin } from './super-admin';

function fail(message: string): never {
  console.error(`admin:create: ${message}`);
  process.exit(1);
}

async function main(): Promise<void> {
  loadEnv({ path: path.resolve(process.cwd(), '.env'), quiet: true });
  loadEnv({ path: path.resolve(process.cwd(), '../../.env'), quiet: true });

  if (process.env.ADMIN_ROLE && process.env.ADMIN_ROLE !== 'super_admin') {
    fail('this script only manages the super admin; invite other admins from the admin panel');
  }
  const email = emailSchema.safeParse(process.env.ADMIN_EMAIL ?? '');
  if (!email.success) fail('set ADMIN_EMAIL to a valid email address');
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) fail('DATABASE_URL is not set');

  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl }) });
  try {
    const { outcome, userId } = await upsertSuperAdmin(prisma, {
      email: email.data,
      password: process.env.ADMIN_PASSWORD ?? '',
      name: process.env.ADMIN_NAME || undefined,
      replace: process.env.ADMIN_REPLACE === 'yes',
    });
    const done = {
      created: 'created the super admin',
      password_reset: "reset the super admin's password",
      replaced: 'replaced the super admin (the previous one is blocked and logged out)',
    }[outcome];
    console.log(`admin:create: ${done}: ${email.data} (${userId})`);
  } catch (error) {
    if (error instanceof SuperAdminError) fail(error.message);
    throw error;
  } finally {
    await prisma.$disconnect();
  }
}

void main();
