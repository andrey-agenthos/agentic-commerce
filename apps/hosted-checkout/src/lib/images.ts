import { storefront, type Caller } from './api';

// The pictures of order lines, in one F09 `media.assets` call.

/** `/{token}/i/{ast_…}/r{rev}/{transform}/{name}` (F09 §8.3.1), with or without a host. */
const DELIVERY_URL = /^((?:https?:\/\/[^/]+)?\/[\w-]+\/i\/ast_\w+\/r\d+\/)[^/]+(\/.+)$/;

/** An F09 image at a width of F09's default `allowed_widths`; any other URL stays as it is. */
export const imageAtWidth = (url: string, width: number): string =>
  url.replace(
    DELIVERY_URL,
    (_match, head: string, tail: string) => `${head}f_auto,q_auto,w_${String(width)}${tail}`,
  );

/** Asset id → URL for the pictures that can be shown; an order without pictures is complete too. */
export async function lineImages(
  caller: Caller,
  ids: readonly (string | null | undefined)[],
): Promise<Record<string, string>> {
  const wanted = [...new Set(ids.filter((id) => typeof id === 'string'))].slice(0, 100);
  if (wanted.length === 0) return {};
  const found = await storefront<{ items: { id: string; url: string }[] }>(
    caller,
    'POST',
    '/media/assets',
    { ids: wanted },
  );
  if (!found.ok) return {};
  // Shown at 64 px, sharp on dense screens.
  return Object.fromEntries(found.data.items.map(({ id, url }) => [id, imageAtWidth(url, 160)]));
}
