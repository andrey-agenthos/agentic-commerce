import type { AssetRef, EntityRef, Issue } from './types.js';

/** What the library needs to know about an asset (F09 `asset_usage` lookups, BR-F21-11). */
export type AssetFacts = {
  kind: string;
  visibility: 'public' | 'private';
  trashed: boolean;
};
export interface ReferenceLookup {
  /** The facts of each existing asset by id; ids that do not exist are absent. */
  assets(ids: readonly string[]): Promise<ReadonlyMap<string, AssetFacts>>;
  /** Whether each entity exists (it may be unpublished, BR-F21-11). */
  entities(refs: readonly Pick<EntityRef, 'entity_type' | 'id'>[]): Promise<ReadonlySet<string>>;
}

export const entityKey = (ref: Pick<EntityRef, 'entity_type' | 'id'>): string =>
  `${ref.entity_type}:${ref.id}`;

/**
 * BR-F21-11: every referenced asset must exist, be public and not trashed and have a kind the
 * block accepts; referenced products, collections, categories, brands, pages and variants must
 * exist. Returns one issue per bad reference with the path of the offending field.
 */
export async function checkReferences(
  refs: { assets: readonly AssetRef[]; entities: readonly EntityRef[] },
  lookup: ReferenceLookup,
): Promise<Issue[]> {
  const issues: Issue[] = [];
  const assetIds = [...new Set(refs.assets.map((ref) => ref.asset_id))];
  const facts = assetIds.length > 0 ? await lookup.assets(assetIds) : new Map<string, AssetFacts>();
  for (const ref of refs.assets) {
    const asset = facts.get(ref.asset_id);
    if (!asset)
      issues.push({
        code: 'INVALID_REFERENCE',
        path: ref.path,
        details: { reason: 'asset_not_found' },
      });
    else if (asset.trashed) issues.push({ code: 'ASSET_TRASHED', path: ref.path });
    else if (asset.visibility === 'private') issues.push({ code: 'ASSET_PRIVATE', path: ref.path });
    else if (!ref.kinds.includes(asset.kind)) {
      issues.push({
        code: 'KIND_MISMATCH',
        path: ref.path,
        details: { asset_kind: asset.kind, accepted: ref.kinds },
      });
    }
  }
  const unique = new Map(refs.entities.map((ref) => [entityKey(ref), ref]));
  const found = unique.size > 0 ? await lookup.entities([...unique.values()]) : new Set<string>();
  for (const ref of refs.entities) {
    if (!found.has(entityKey(ref))) {
      issues.push({
        code: 'INVALID_REFERENCE',
        path: ref.path,
        details: { reason: 'entity_not_found', entity_type: ref.entity_type },
      });
    }
  }
  return issues;
}
