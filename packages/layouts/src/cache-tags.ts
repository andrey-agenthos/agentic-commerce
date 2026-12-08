import { sha256 } from './util.js';

// F27 BR-F27-34, F04 §8.16: the surrogate tag of a layout *slot* in the resolution order (§8.7).
// A Storefront read carries the tag of every candidate it looked at up to the one that matched,
// so publishing or deleting a layout of a more specific candidate (a new entity override, a new
// channel-specific layout) purges the pages that fell back past it. The F04 purge consumer builds
// the same tag from the `storefront_layout.published` / `.deleted` payload (`client_key`, `target`,
// `channel_id`), so the tag is a pure function of those public values.

export type LayoutTagTarget = {
  type: string;
  /** The public entity id (`prd_…`), null for group and type defaults. */
  id: string | null;
  /** The custom placement key or the group slug, null otherwise. */
  key: string | null;
};

/** `lay:t:<16 hex>`, ≤ 64 characters whatever the key lengths (F04 §8.16 tag limit). */
export function layoutTargetTag(
  clientKey: string,
  target: LayoutTagTarget,
  channelId: string | null,
): string {
  const source = [clientKey, target.type, target.id ?? '', target.key ?? '', channelId ?? ''].join(
    '\u0000',
  );
  return `lay:t:${sha256(source).slice(0, 16)}`;
}
