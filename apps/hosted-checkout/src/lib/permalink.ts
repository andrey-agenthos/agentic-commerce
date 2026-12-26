import { createHash } from 'node:crypto';
import { CallFailed, type Call } from './payment';

// F30 §8.7 cart permalinks: `/{env}/cart/{channel}?items=REF:QTY[,REF:QTY…]&code=…&email=…&locale=…`.

export type PermalinkItem = { ref: string; quantity: number };

const MAX_QUANTITY = 999;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** A reference that was encoded twice, or as it is when a mangled link cannot be decoded. */
function decoded(ref: string): string {
  try {
    return decodeURIComponent(ref);
  } catch {
    return ref;
  }
}

/** The `items` parameter; null when it is missing, malformed or longer than `maxLines`. */
export function parseItems(value: string | null, maxLines: number): PermalinkItem[] | null {
  if (value === null || value.trim() === '') return null;
  const items: PermalinkItem[] = [];
  for (const part of value.split(',')) {
    const at = part.lastIndexOf(':');
    if (at <= 0) return null;
    const ref = decoded(part.slice(0, at)).trim();
    const quantity = Number(part.slice(at + 1));
    if (ref === '' || !Number.isInteger(quantity) || quantity < 1 || quantity > MAX_QUANTITY) {
      return null;
    }
    items.push({ ref, quantity });
  }
  return items.length > maxLines ? null : items;
}

/** BR-F30-71: one checkout per link and browser for 30 minutes, keyed by its lines and code. */
export function permalinkKey(items: PermalinkItem[], code: string | null): string {
  const normal = items
    .map((item) => `${item.ref}:${String(item.quantity)}`)
    .sort()
    .join(',');
  return createHash('sha256')
    .update(`${normal}|${code ?? ''}`)
    .digest('base64url')
    .slice(0, 16);
}

export const permalinkCookie = (key: string) => `hco_pl_${key}`;
export const PERMALINK_REUSE_SECONDS = 30 * 60;

/**
 * Creates the checkout of a permalink: an empty checkout, then each line on its own so an
 * unavailable one is skipped and named (AC-F30-14), then the code. Variant ids only: a `sku:`
 * reference has no Storefront lookup, the link builder resolves SKUs to ids.
 */
export async function openPermalink(
  call: Call,
  input: {
    channel: string;
    items: PermalinkItem[];
    code: string | null;
    email: string | null;
    locale: string | null;
    visitorId: string | null;
  },
): Promise<{ checkoutId: string; added: number; skipped: string[] }> {
  const checkout = await call<{ id: string }>('POST', '/checkout', {
    channel: input.channel,
    ...(input.email !== null && EMAIL.test(input.email) ? { email: input.email } : {}),
    ...(input.locale === null ? {} : { locale: input.locale }),
    ...(input.visitorId === null ? {} : { visitor_id: input.visitorId }),
  });
  const base = `/checkout/${encodeURIComponent(checkout.id)}`;
  const skipped: string[] = [];
  let added = 0;
  for (const item of input.items) {
    if (!item.ref.startsWith('var_')) {
      skipped.push(item.ref);
      continue;
    }
    try {
      await call('POST', `${base}/lines`, {
        lines: [{ variant_id: item.ref, quantity: item.quantity }],
      });
      added += 1;
    } catch (error) {
      // An item is only named as not available when the store said so.
      if (error instanceof CallFailed && error.temporary) throw error;
      skipped.push(item.ref);
    }
  }
  if (input.code !== null && added > 0) {
    // An inactive code stays on the checkout with its F13 hint; a refused one is left out.
    await call('POST', `${base}/promo-codes`, { code: input.code }).catch(() => undefined);
  }
  return { checkoutId: checkout.id, added, skipped };
}
