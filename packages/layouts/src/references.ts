import { parseAspect, type Reference } from './fields.js';
import type { Issue } from './types.js';

// BR-F27-15: what the owners (F09 assets, F07/F08/F21 entities) say about the references of a document.

export type AssetFacts = {
  kind: string;
  visibility: 'public' | 'private';
  trashed: boolean;
  width?: number | null;
  height?: number | null;
};
export type EntityFacts = { published: boolean };
export type ReferenceFacts = {
  assets: ReadonlyMap<string, AssetFacts>;
  /** Keyed `entityKey(type, id)`; absent = does not exist in the environment. */
  entities: ReadonlyMap<string, EntityFacts>;
};

export const entityKey = (type: string, id: string): string => `${type}:${id}`;
const ASPECT_TOLERANCE = 0.02;

export function checkReferences(
  references: readonly Reference[],
  facts: ReferenceFacts,
): { issues: Issue[]; warnings: Issue[] } {
  const issues: Issue[] = [];
  const warnings: Issue[] = [];
  for (const ref of references) {
    if (ref.kind === 'entity') {
      const found = facts.entities.get(entityKey(ref.entity_type, ref.id));
      if (!found) {
        issues.push({
          code: 'REFERENCE_NOT_FOUND',
          path: ref.path,
          details: { entity_type: ref.entity_type, id: ref.id },
        });
      } else if (!found.published) {
        warnings.push({
          code: 'REFERENCE_UNPUBLISHED',
          path: ref.path,
          details: { entity_type: ref.entity_type },
        });
      }
      continue;
    }
    const asset = facts.assets.get(ref.asset_id);
    if (!asset) {
      issues.push({
        code: 'REFERENCE_NOT_FOUND',
        path: ref.path,
        details: { entity_type: 'asset', id: ref.asset_id },
      });
      continue;
    }
    const start = issues.length;
    const failed = () => issues.length > start;
    const fail = (reason: string, extra: Record<string, unknown> = {}) => {
      issues.push({ code: 'ASSET_CONSTRAINT', path: ref.path, details: { reason, ...extra } });
    };
    if (asset.trashed) fail('trashed');
    else if (asset.visibility === 'private') fail('private');
    else if (ref.kinds.length > 0 && !ref.kinds.includes(asset.kind)) {
      fail('kind', { accepted: ref.kinds, actual: asset.kind });
    }
    if (!failed() && ref.aspect_ratio.length > 0) {
      const { width, height } = asset;
      if (!width || !height) fail('dimensions_unknown');
      else {
        const actual = width / height;
        const ok = ref.aspect_ratio.some((entry) => {
          const target = parseAspect(entry);
          return target !== null && Math.abs(actual / target - 1) <= ASPECT_TOLERANCE;
        });
        if (!ok) fail('aspect_ratio', { accepted: ref.aspect_ratio });
      }
    }
    if (!failed() && ref.min_width !== undefined && (asset.width ?? 0) < ref.min_width) {
      fail('min_width', { min_width: ref.min_width });
    }
    if (!failed() && ref.min_height !== undefined && (asset.height ?? 0) < ref.min_height) {
      fail('min_height', { min_height: ref.min_height });
    }
  }
  return { issues, warnings };
}
