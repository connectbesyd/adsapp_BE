import { Prisma } from '../../generated/prisma/client';

/** A unique constraint was violated (Prisma P2002), e.g. two requests raced to insert. */
export function isUniqueViolation(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
}
