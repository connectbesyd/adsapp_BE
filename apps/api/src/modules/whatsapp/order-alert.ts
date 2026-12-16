import { formatRupees, WHATSAPP } from '@adsapp/shared';
import { param } from '../../infra/whatsapp/whatsapp.client';
import { parseSnapshot } from '../orders/order.mapper';

export interface AlertOrder {
  number: bigint;
  total: number;
  deliveryFee: number;
  note: string | null;
  addressSnapshot: unknown;
  shop: { name: string };
  items: { name: string; variantLabel?: string | null; quantity: number; lineTotal: number }[];
}

/**
 * The 8 body variables of the order alert template, in order:
 *   New order #{{1}} for {{2}}
 *   Customer: {{3}}, {{4}}
 *   Address: {{5}}
 *   Items: {{6}}
 *   Total: {{7}} (cash on delivery)
 *   Note: {{8}}
 * Built from the order when the message is sent, never stored. Long parts
 * are cut so the message stays under WhatsApp's 1,024 characters; the
 * "Open order" button shows the rest.
 */
export function orderAlertBody(order: AlertOrder): string[] {
  const s = parseSnapshot(order.addressSnapshot);
  const address = s
    ? [s.line, s.landmark && `near ${s.landmark}`, s.area, s.pincode].filter(Boolean).join(', ')
    : '';
  const items = itemsText(order.items);
  const total = `₹${formatRupees(order.total)}${
    order.deliveryFee > 0 ? ` incl. ₹${formatRupees(order.deliveryFee)} delivery` : ''
  }`;
  return [
    String(order.number),
    cut(order.shop.name, WHATSAPP.MAX_NAME_TEXT),
    cut(s?.customerName ?? 'Customer', WHATSAPP.MAX_NAME_TEXT),
    s?.customerPhone ?? '-',
    cut(address, WHATSAPP.MAX_ADDRESS_TEXT),
    items,
    total,
    cut(order.note ?? '', WHATSAPP.MAX_NOTE_TEXT),
  ].map(param);
}

/** "Rice 5 kg ×2 ₹500, Dal ×1 ₹140 … and 3 more" within MAX_ITEMS_TEXT. */
export function itemsText(items: AlertOrder['items']): string {
  const parts = items.map(
    (i) =>
      `${i.name}${i.variantLabel ? ` ${i.variantLabel}` : ''} ×${i.quantity} ₹${formatRupees(i.lineTotal)}`,
  );
  let text = '';
  for (let n = 0; n < parts.length; n++) {
    const rest = parts.length - n - 1;
    const next = text ? `${text}, ${parts[n]}` : parts[n]!;
    const suffix = rest > 0 ? ` … and ${rest} more` : '';
    if ((next + suffix).length > WHATSAPP.MAX_ITEMS_TEXT) {
      // The text so far was accepted with exactly this suffix, so it fits.
      if (text) return `${text} … and ${parts.length - n} more`;
      return `${cut(parts[n]!, WHATSAPP.MAX_ITEMS_TEXT - suffix.length)}${suffix}`;
    }
    text = next;
  }
  return text;
}

function cut(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}
