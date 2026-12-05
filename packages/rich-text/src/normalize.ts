import { randomBytes } from 'node:crypto';
import { BLOCK_TYPES, CATALOG, CUSTOM_BLOCK, isCatalogType } from './catalog.js';
import { BLOCK_ID, newBlockId } from './ids.js';
import { plaintextOf } from './plaintext.js';
import type { FieldPolicy } from './policy.js';
import type {
  AssetRef,
  Block,
  EntityRef,
  Issue,
  NormalizeResult,
  RichTextDocument,
  Warning,
} from './types.js';

/** BR-F21-20. */
export const DOCUMENT_LIMITS = { bytes: 1024 * 1024, blocks: 1000, depth: 2 } as const;
export const DOCUMENT_VERSION = '2.30';

export class RichTextError extends Error {
  constructor(readonly issues: Issue[]) {
    super(`Invalid rich-text document: ${issues.map((i) => `${i.code} at ${i.path}`).join(', ')}`);
    this.name = 'RichTextError';
  }
}

export type NormalizeOptions = {
  policy: FieldPolicy;
  /** The actor may write `html` blocks (`pages:write_html`). */
  canWriteHtml?: boolean;
  /** Block ids when a block has none; defaults to random base62. */
  newId?: () => string;
  /** The clock for `time` when the document has none. */
  now?: () => number;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * §8.1.4. Returns the normalized document with its plaintext projection, the references to check
 * and the warnings (content that was stripped, not rejected); throws `RichTextError` listing every
 * rejection with its path. Asset and entity existence is checked by `checkReferences`.
 */
export function normalizeDocument(input: unknown, options: NormalizeOptions): NormalizeResult {
  const issues: Issue[] = [];
  const warnings: Warning[] = [];
  const assetRefs: AssetRef[] = [];
  const entityRefs: EntityRef[] = [];
  const ids = new Set<string>();
  const newId = options.newId ?? (() => newBlockId(randomBytes));
  let count = 0;

  if (!isRecord(input) || !Array.isArray(input['blocks'])) {
    throw new RichTextError([{ code: isRecord(input) ? 'REQUIRED' : 'INVALID', path: 'blocks' }]);
  }
  if (Buffer.byteLength(JSON.stringify(input)) > DOCUMENT_LIMITS.bytes) {
    throw new RichTextError([
      { code: 'PAYLOAD_TOO_LARGE', path: '', details: { max_bytes: DOCUMENT_LIMITS.bytes } },
    ]);
  }

  const walk = (raw: unknown[], base: string, depth: number): Block[] => {
    const out: Block[] = [];
    raw.forEach((entry, index) => {
      const path = `${base}[${String(index)}]`;
      count += 1;
      if (count === DOCUMENT_LIMITS.blocks + 1) {
        issues.push({
          code: 'TOO_MANY_ITEMS',
          path: base,
          details: { max: DOCUMENT_LIMITS.blocks },
        });
      }
      if (count > DOCUMENT_LIMITS.blocks) return;
      if (!isRecord(entry)) {
        issues.push({ code: 'INVALID', path });
        return;
      }
      const type = entry['type'];
      if (typeof type !== 'string') {
        issues.push({ code: 'REQUIRED', path: `${path}.type` });
        return;
      }
      const custom = CUSTOM_BLOCK.test(type);
      const known = isCatalogType(type) ? type : null;
      if (known === null && !custom) {
        issues.push({ code: 'BLOCK_TYPE_UNKNOWN', path: `${path}.type`, details: { type } });
        return;
      }
      const allowed = custom
        ? options.policy.custom
        : (options.policy.allowed as readonly string[]).includes(type);
      if (!allowed) {
        issues.push({ code: 'BLOCK_TYPE_NOT_ALLOWED', path: `${path}.type`, details: { type } });
        return;
      }
      if (type === 'html' && options.canWriteHtml !== true) {
        issues.push({
          code: 'PERMISSION_DENIED',
          path: `${path}.type`,
          details: { permission: 'pages:write_html' },
        });
        return;
      }

      const given = entry['id'];
      let id = typeof given === 'string' ? given : '';
      if (!BLOCK_ID.test(id) || ids.has(id)) {
        let next = newId();
        for (let attempt = 0; ids.has(next) && attempt < 16; attempt += 1) next = newId();
        // A source that keeps returning a taken id would loop forever: fall back to a random one.
        id = ids.has(next) ? newBlockId(randomBytes) : next;
      }
      ids.add(id);

      const data = isRecord(entry['data']) ? entry['data'] : {};
      let cleaned: Record<string, unknown>;
      if (known === null) {
        cleaned = data;
      } else {
        const sub = (code: string, field: string, details?: Record<string, unknown>) => ({
          code,
          path: `${path}.${field}`,
          ...(details ? { details } : {}),
        });
        cleaned = CATALOG[known](data, {
          issue: (code, field, details) => issues.push(sub(code, field, details)),
          warn: (code, field, details) => warnings.push(sub(code, field, details)),
          asset: (assetId, field, kinds) =>
            assetRefs.push({
              asset_id: assetId,
              path: `${path}.${field}`,
              block_type: type,
              kinds,
            }),
          entity: (ref, field) => entityRefs.push({ ...ref, path: `${path}.${field}` }),
          nested: (blocks, field, parent) => {
            if (!Array.isArray(blocks)) {
              issues.push(sub('INVALID', field));
              return [];
            }
            if (depth + 1 > DOCUMENT_LIMITS.depth) {
              issues.push(sub('BLOCK_NESTING_INVALID', field, { max: DOCUMENT_LIMITS.depth }));
              return [];
            }
            const children = walk(blocks, `${path}.${field}`, depth + 1);
            children.forEach((child, childIndex) => {
              if (child.type === 'accordion' || child.type === 'columns') {
                issues.push({
                  code: 'BLOCK_NESTING_INVALID',
                  path: `${path}.${field}[${String(childIndex)}].type`,
                  details: { parent },
                });
              }
            });
            return children;
          },
        });
      }
      out.push({ id, type, data: cleaned });
    });
    return out;
  };

  const blocks = walk(input['blocks'], 'blocks', 0);
  if (issues.length > 0) throw new RichTextError(issues);

  const time =
    typeof input['time'] === 'number' && Number.isFinite(input['time'])
      ? input['time']
      : (options.now ?? Date.now)();
  const document: RichTextDocument = { time, version: DOCUMENT_VERSION, blocks };
  return {
    document,
    plaintext: plaintextOf(document),
    warnings,
    asset_refs: assetRefs,
    entity_refs: entityRefs,
  };
}

export { BLOCK_TYPES };
