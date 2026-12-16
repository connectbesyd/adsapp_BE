import { maskPhone } from '@adsapp/shared';

/**
 * A landline such as "0484 2345678" → "04•••••678": keeps the first two and
 * last three digits, like `maskPhone`, without adding a +91 that a landline
 * never had. Too short to hide anything → all dots.
 */
export function maskLandline(landline: string | null): string | null {
  if (!landline) return null;
  const digits = landline.replace(/\D/g, '');
  if (digits.length < 6) return '•••••';
  return `${digits.slice(0, 2)}•••••${digits.slice(-3)}`;
}

/** The shop's own numbers in the admin shop detail; support sees them masked (rule 13). */
export function shopContacts(
  shop: { whatsapp: string | null; landline: string | null },
  masked: boolean,
): { whatsapp: string | null; landline: string | null } {
  return masked
    ? { whatsapp: maskPhone(shop.whatsapp), landline: maskLandline(shop.landline) }
    : { whatsapp: shop.whatsapp, landline: shop.landline };
}
