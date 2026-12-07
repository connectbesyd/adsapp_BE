import { Prisma } from '../../generated/prisma/client';

/** A unique constraint was violated (Prisma P2002), e.g. two requests raced to insert. */
export function isUniqueViolation(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
}

/**
 * The name of the unique index a P2002 broke (e.g. `code_signups_phone_hash_key`),
 * or null when it isn't a unique violation or the driver didn't say. With the
 * pg driver adapter the name is in `meta.driverAdapterError.cause.constraint.index`.
 */
export function uniqueViolationIndex(error: unknown): string | null {
  if (!isUniqueViolation(error)) return null;
  const meta = (error as Prisma.PrismaClientKnownRequestError).meta as
    { driverAdapterError?: { cause?: { constraint?: { index?: unknown } } } } | undefined;
  const index = meta?.driverAdapterError?.cause?.constraint?.index;
  return typeof index === 'string' ? index : null;
}
