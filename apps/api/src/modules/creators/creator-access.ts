import { HttpStatus } from '@nestjs/common';
import { ErrorCode } from '@adsapp/shared';
import { AppError } from '../../common/errors/app-error';
import type { CreatorProfile, Prisma } from '../../generated/prisma/client';

type Db = Pick<Prisma.TransactionClient, 'creatorProfile'>;

export function creatorRequired(): AppError {
  return new AppError(
    ErrorCode.CREATOR_REQUIRED,
    'Only approved Adsapp creators can do this. Apply from your profile.',
    HttpStatus.FORBIDDEN,
  );
}

/** The user's creator approval while it is active; null otherwise. */
export async function activeCreator(db: Db, userId: string): Promise<CreatorProfile | null> {
  const profile = await db.creatorProfile.findUnique({ where: { userId } });
  return profile?.status === 'active' ? profile : null;
}

/** The active creator, or CREATOR_REQUIRED (also while the programme is switched off). */
export async function requireCreator(
  db: Db,
  userId: string,
  programmeOn: boolean,
): Promise<CreatorProfile> {
  const profile = programmeOn ? await activeCreator(db, userId) : null;
  if (!profile) throw creatorRequired();
  return profile;
}
