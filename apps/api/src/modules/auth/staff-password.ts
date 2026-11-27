import { randomInt } from 'node:crypto';
import * as argon2 from 'argon2';

/** No 0/O, 1/I/L: the owner reads it out or writes it down for the staff member. */
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789';
const LENGTH = 10;

/** A random temporary password for a new staff login or an owner reset (S-18). */
export function temporaryPassword(): string {
  let out = '';
  for (let i = 0; i < LENGTH; i++) out += ALPHABET[randomInt(ALPHABET.length)];
  return out;
}

export function hashPassword(password: string): Promise<string> {
  return argon2.hash(password);
}

export function verifyPassword(hash: string, password: string): Promise<boolean> {
  return argon2.verify(hash, password);
}
