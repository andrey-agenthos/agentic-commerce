import { encodePublicId, eventRegistry, type EventEnvelope } from '@commerce/contracts';
import type { ConsumerDefinition } from './consumer.js';

/**
 * Storefront cache invalidation (F04 §8.16, slice F04.15). A Storefront response carries the
 * surrogate tags of what it shows; when an event says one of those changed, the `cache_purge`
 * consumer purges the tags at the CDN. The CDN adapter implements `CachePurger`.
 *
 * Tags: `env:<env_…>` (all of an environment), a public id (`prd_…`, `var_…`, `cat_…`, `col_…`,
 * `brd_…`, `lay_…`), `chn:<chn_…>`, `list:product`, `list:product:<chn_…>`, `list:category`,
 * `list:collection`, `settings`.
 */
export interface CachePurger {
  /** Purges every cached response carrying any of `tags` in the environment (raw UUID). */
  purge(environmentId: string, tags: readonly string[]): Promise<void>;
}

/** No CDN in front: nothing to purge. The default until a CDN adapter is configured. */
export class NoopCachePurger implements CachePurger {
  purge(): Promise<void> {
    return Promise.resolve();
  }
}

/** Keeps the purges in memory, for tests. */
export class RecordingCachePurger implements CachePurger {
  readonly purges: { environmentId: string; tags: string[] }[] = [];

  purge(environmentId: string, tags: readonly string[]): Promise<void> {
    this.purges.push({ environmentId, tags: [...tags] });
    return Promise.resolve();
  }

  /** Every tag purged in the environment so far. */
  tagsOf(environmentId: string): Set<string> {
    return new Set(
      this.purges.filter((entry) => entry.environmentId === environmentId).flatMap((e) => e.tags),
    );
  }
}

/** The most tags one purge call carries (8.16). */
export const PURGE_BATCH_TAGS = 100;
/** How long tags of an environment gather before they are purged together. */
export const PURGE_WINDOW_MS = 1000;

/**
 * Gathers the tags of an environment for `windowMs` and purges them in calls of at most 100 tags,
 * so a bulk import does not send one purge per row.
 */
export class BatchingCachePurger implements CachePurger {
  readonly #pending = new Map<
    string,
    { tags: Set<string>; timer: NodeJS.Timeout; done: Promise<void>; resolve: () => void }
  >();

  constructor(
    private readonly target: CachePurger,
    private readonly windowMs = PURGE_WINDOW_MS,
    private readonly onError: (error: unknown) => void = (error) => {
      console.error('storefront cache purge failed', error);
    },
  ) {}

  purge(environmentId: string, tags: readonly string[]): Promise<void> {
    let entry = this.#pending.get(environmentId);
    if (!entry) {
      let resolve: () => void = () => undefined;
      const done = new Promise<void>((r) => {
        resolve = r;
      });
      const timer = setTimeout(() => void this.#flush(environmentId), this.windowMs);
      entry = { tags: new Set(), timer, done, resolve };
      this.#pending.set(environmentId, entry);
    }
    for (const tag of tags) entry.tags.add(tag);
    return entry.done;
  }

  /** Purges everything pending now. */
  async flush(): Promise<void> {
    await Promise.all([...this.#pending.keys()].map((id) => this.#flush(id)));
  }

  async #flush(environmentId: string): Promise<void> {
    const entry = this.#pending.get(environmentId);
    if (!entry) return;
    this.#pending.delete(environmentId);
    clearTimeout(entry.timer);
    const all = [...entry.tags];
    try {
      for (let start = 0; start < all.length; start += PURGE_BATCH_TAGS) {
        await this.target.purge(environmentId, all.slice(start, start + PURGE_BATCH_TAGS));
      }
    } catch (error) {
      this.onError(error);
    } finally {
      entry.resolve();
    }
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** `prd_…` as given, or the public id of a raw UUID; anything else is not a reference. */
function publicId(prefix: string, value: unknown): string | null {
  if (typeof value !== 'string') return null;
  if (value.startsWith(`${prefix}_`)) return value;
  return UUID.test(value) ? encodePublicId(prefix, value) : null;
}

/** The subject types whose public id is a surrogate tag, and the list they appear in. */
const SUBJECTS: Record<string, { prefix: string; list?: string }> = {
  product: { prefix: 'prd', list: 'list:product' },
  product_variant: { prefix: 'var', list: 'list:product' },
  // B1A.11: a product type's attributes shape every product of the type (detail and listings).
  product_type: { prefix: 'pty', list: 'list:product' },
  category: { prefix: 'cat', list: 'list:category' },
  collection: { prefix: 'col', list: 'list:collection' },
  brand: { prefix: 'brd' },
  storefront_layout: { prefix: 'lay' },
};

/** Settings whose change can alter any Storefront response of the environment. */
const SETTINGS_EVENTS: ReadonlySet<string> = new Set([
  'store_settings.updated',
  'developer_settings.updated',
]);

/**
 * The event types the `cache_purge` consumer reads: every registered event about a subject that
 * has a surrogate tag, a channel, or the settings.
 */
export function cachePurgeEventTypes(): string[] {
  return eventRegistry
    .list()
    .filter(
      (definition) =>
        definition.subjectType in SUBJECTS ||
        definition.subjectType === 'channel' ||
        SETTINGS_EVENTS.has(definition.type),
    )
    .map((definition) => definition.type)
    .sort();
}

/**
 * The surrogate tags an event invalidates (8.16 table). The subject's public id; the product of a
 * variant; the list the subject appears in, per channel when the event names one; `chn:` for a
 * channel change; `settings` for store settings. Unknown events purge nothing.
 */
export function purgeTagsFor(envelope: EventEnvelope): string[] {
  const tags = new Set<string>();
  const data = (envelope.data ?? {}) as Record<string, unknown>;
  const subject = SUBJECTS[envelope.subject.type];
  if (subject) {
    const own = publicId(subject.prefix, envelope.subject.id);
    if (own) tags.add(own);
    if (subject.list) tags.add(subject.list);
  }
  const product = publicId('prd', data['product_id']);
  if (product) {
    tags.add(product);
    tags.add('list:product');
  }
  const variant = publicId('var', data['variant_id']);
  if (variant) tags.add(variant);
  const channel = publicId('chn', envelope.channel_id ?? data['channel_id']);
  if (channel && tags.has('list:product')) tags.add(`list:product:${channel}`);
  if (envelope.subject.type === 'channel') {
    const own = publicId('chn', envelope.subject.id);
    if (own) tags.add(`chn:${own}`);
  }
  if (SETTINGS_EVENTS.has(envelope.type)) tags.add('settings');
  return [...tags];
}

/** The `cache_purge` consumer (8.16): maps each event to its tags and hands them to the purger. */
export function cachePurgeConsumer(purger: CachePurger): ConsumerDefinition {
  return {
    key: 'cache_purge',
    types: cachePurgeEventTypes(),
    async handle(envelope) {
      const tags = purgeTagsFor(envelope);
      if (tags.length > 0) await purger.purge(envelope.environment_id, tags);
    },
  };
}
