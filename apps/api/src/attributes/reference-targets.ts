import { decodePublicId } from '@commerce/contracts';
import { db, inArray, schema } from '@commerce/db';
import type { ReferenceEntity, ReferenceTarget, ReferenceTargets } from './ports.js';
import { REFERENCE_PREFIX } from './references.js';

/** How a caller names targets: raw ids, a slug or an external reference. */
export type ReferenceLookup =
  { ids: readonly string[] } | { slug: string } | { externalReference: string };

/** What the module that owns an entity answers about it (F06 §5.13.11). */
export interface ReferenceSource {
  /** Targets in the current environment that are not in the trash. */
  find(by: ReferenceLookup): Promise<ReferenceTarget[]>;
  /** The ids a shopper may see in the channel (BR-F06-39). */
  visibleIn(ids: readonly string[], channelId: string): Promise<string[]>;
}

/** `ReferenceTargets` over the modules that own the entities; wired in `app.module.ts`. */
export class EntityReferenceTargets implements ReferenceTargets {
  constructor(
    private readonly sources: Record<ReferenceEntity, ReferenceSource>,
    private readonly pageTypes: (ids: readonly string[]) => Promise<string[]>,
  ) {}

  async resolve(entity: ReferenceEntity, reference: string): Promise<ReferenceTarget | null> {
    const [found] = await this.sources[entity].find(lookupOf(entity, reference));
    return found ?? null;
  }

  async describe(
    entity: ReferenceEntity,
    ids: readonly string[],
  ): Promise<Map<string, ReferenceTarget>> {
    if (ids.length === 0) return new Map();
    const found = await this.sources[entity].find({ ids });
    return new Map(found.map((target) => [target.id, target]));
  }

  async visibleIn(
    entity: ReferenceEntity,
    ids: readonly string[],
    channel: string,
  ): Promise<Set<string>> {
    if (ids.length === 0) return new Set();
    return new Set(await this.sources[entity].visibleIn(ids, channel));
  }

  async existingTypes(entity: ReferenceEntity, typeIds: readonly string[]): Promise<Set<string>> {
    if (typeIds.length === 0) return new Set();
    if (entity === 'page') return new Set(await this.pageTypes(typeIds));
    if (entity !== 'product' && entity !== 'product_variant') return new Set();
    const rows = await db
      .select({ id: schema.productType.id })
      .from(schema.productType)
      .where(inArray(schema.productType.id, [...typeIds]));
    return new Set(rows.map((row) => row.id));
  }
}

function lookupOf(entity: ReferenceEntity, reference: string): ReferenceLookup {
  if (reference.startsWith('slug:')) return { slug: reference.slice(5) };
  if (reference.startsWith('ext:')) return { externalReference: reference.slice(4) };
  const id = decodePublicId(REFERENCE_PREFIX[entity], reference);
  return { ids: id === undefined ? [] : [id] };
}
