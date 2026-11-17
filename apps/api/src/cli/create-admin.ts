/**
 * Creates an admin account, or resets its password and role.
 *
 *   ADMIN_EMAIL=a@adsapp.in ADMIN_PASSWORD='…' [ADMIN_ROLE=super_admin] [ADMIN_NAME='…'] \
 *     pnpm --filter api admin:create
 *
 * In the production image: `node dist/cli/create-admin.js` with the same variables.
 * Login then needs the password plus an OTP sent to ADMIN_EMAIL.
 */
import path from 'node:path';
import { ADMIN_ROLES, emailSchema, type UserRole } from '@adsapp/shared';
import { PrismaPg } from '@prisma/adapter-pg';
import * as argon2 from 'argon2';
import { config as loadEnv } from 'dotenv';
import { PrismaClient } from '../generated/prisma/client';

const MIN_PASSWORD_LENGTH = 12;

function fail(message: string): never {
  console.error(`create-admin: ${message}`);
  process.exit(1);
}

async function main(): Promise<void> {
  loadEnv({ path: path.resolve(process.cwd(), '.env'), quiet: true });
  loadEnv({ path: path.resolve(process.cwd(), '../../.env'), quiet: true });

  const email = emailSchema.safeParse(process.env.ADMIN_EMAIL ?? '');
  if (!email.success) fail('set ADMIN_EMAIL to a valid email address');
  const password = process.env.ADMIN_PASSWORD ?? '';
  if (password.length < MIN_PASSWORD_LENGTH) {
    fail(`set ADMIN_PASSWORD (at least ${MIN_PASSWORD_LENGTH} characters)`);
  }
  const role = (process.env.ADMIN_ROLE ?? 'super_admin') as UserRole;
  if (!ADMIN_ROLES.includes(role)) fail(`ADMIN_ROLE must be one of ${ADMIN_ROLES.join(', ')}`);
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) fail('DATABASE_URL is not set');

  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl }) });
  try {
    const existing = await prisma.user.findUnique({
      where: { email: email.data },
      select: { role: true },
    });
    if (existing && !ADMIN_ROLES.includes(existing.role)) {
      fail(
        `${email.data} belongs to an existing ${existing.role} account; use a different email for the admin`,
      );
    }

    const passwordHash = await argon2.hash(password);
    const now = new Date();
    const name = process.env.ADMIN_NAME;
    const credential = {
      passwordHash,
      passwordChangedAt: now,
      failedAttempts: 0,
      lockedUntil: null,
    };
    const user = await prisma.user.upsert({
      where: { email: email.data },
      create: {
        email: email.data,
        emailVerifiedAt: now,
        role,
        name,
        adminCredential: { create: credential },
      },
      update: {
        role,
        status: 'active',
        ...(name && { name }),
        adminCredential: { upsert: { create: credential, update: credential } },
      },
      select: { id: true, email: true, role: true },
    });
    // A password reset ends existing admin sessions.
    await prisma.session.updateMany({
      where: { userId: user.id, revokedAt: null },
      data: { revokedAt: now },
    });
    console.log(
      `create-admin: ${existing ? 'updated' : 'created'} ${user.role} ${user.email} (${user.id})`,
    );
  } finally {
    await prisma.$disconnect();
  }
}

void main();
