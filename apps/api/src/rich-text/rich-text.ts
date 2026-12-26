import { ApiError, isStandardErrorCode, type ErrorItemInput } from '@commerce/contracts';
import {
  checkReferences,
  FIELD_POLICIES,
  normalizeDocument,
  RichTextError,
  type FieldPolicyKey,
  type Issue,
  type NormalizeResult,
  type ReferenceLookup,
} from '@commerce/rich-text';
import { lookupAssetFacts } from '../media/index.js';

/** Domain error codes of F21 §8.1 with their messages; standard codes use the standard ones. */
const MESSAGES: Record<string, string> = {
  BLOCK_TYPE_UNKNOWN: 'The block type does not exist.',
  BLOCK_TYPE_NOT_ALLOWED: 'The block type is not allowed in this field.',
  BLOCK_NESTING_INVALID:
    'The block is nested deeper than allowed or in a block that cannot hold it.',
  COLUMNS_WIDTH_INVALID: 'The widths of the columns must add up to 12.',
  EMBED_HOST_NOT_ALLOWED: 'The embed address is not on the allow-list of its service.',
  ASSET_PRIVATE: 'The asset is private, so it cannot be used in public content.',
  ASSET_TRASHED: 'The asset is in the trash.',
  KIND_MISMATCH: 'The asset is not of a kind this block accepts.',
  CONTENT_STRIPPED: 'Markup that is not allowed was removed.',
};
const STANDARD = new Set([
  'REQUIRED',
  'INVALID',
  'TOO_LONG',
  'OUT_OF_RANGE',
  'TOO_MANY_ITEMS',
  'INVALID_REFERENCE',
  'INVALID_FORMAT',
  'PAYLOAD_TOO_LARGE',
  'PERMISSION_DENIED',
]);
const STATUS: Record<string, number> = { PAYLOAD_TOO_LARGE: 413, PERMISSION_DENIED: 403 };

const fieldOf = (prefix: string, path: string): string =>
  path === '' ? prefix : `${prefix}.${path}`;

function item(prefix: string, issue: Issue) {
  const message = MESSAGES[issue.code];
  return {
    code: issue.code,
    field: fieldOf(prefix, issue.path),
    ...(message === undefined ? {} : { message }),
    ...(issue.details ? { details: issue.details } : {}),
  };
}
const present = (prefix: string, issue: Issue) => {
  const base = item(prefix, issue);
  return { ...base, message: base.message ?? issue.code };
};

export type RichTextInput = {
  document: unknown;
  policy: FieldPolicyKey;
  /** Where the document sits in the caller's input, e.g. `content` or `document`. */
  prefix: string;
  /** The caller holds `pages:write_html`. */
  canWriteHtml: boolean;
  /** The entity check of the owning module; defaults to accepting every reference until F07/F08/F21 exist. */
  entities?: ReferenceLookup['entities'];
  /** Narrows the field policy further: F21 `page_type.allowed_blocks` (null there = all but `html`). */
  allowedBlocks?: readonly string[];
};

/**
 * The shared entry point of the owners (F07, F08, F19, F21): normalizes a document for its field
 * policy and verifies its references (BR-F21-11), or throws an `ApiError` with one item per
 * problem and the path `prefix.blocks[i]…` (AC-F21-06, 07).
 */
export async function normalizeRichText(input: RichTextInput): Promise<
  Omit<NormalizeResult, 'warnings' | 'asset_refs' | 'entity_refs'> & {
    warnings: ReturnType<typeof present>[];
    asset_refs: { asset_id: string; field: string; block_type: string }[];
    entity_refs: { entity_type: string; id: string; field: string }[];
  }
> {
  let result: NormalizeResult;
  try {
    const base = FIELD_POLICIES[input.policy];
    const allowed = input.allowedBlocks;
    result = normalizeDocument(input.document, {
      policy:
        allowed === undefined
          ? base
          : { ...base, allowed: base.allowed.filter((type) => allowed.includes(type)) },
      canWriteHtml: input.canWriteHtml,
    });
  } catch (error) {
    if (error instanceof RichTextError) throw rejection(input.prefix, error.issues);
    throw error;
  }
  const issues = await checkReferences(
    { assets: result.asset_refs, entities: result.entity_refs },
    {
      assets: lookupAssetFacts,
      entities:
        input.entities ??
        ((refs) => Promise.resolve(new Set(refs.map((r) => `${r.entity_type}:${r.id}`)))),
    },
  );
  if (issues.length > 0) throw rejection(input.prefix, issues);
  return {
    document: result.document,
    plaintext: result.plaintext,
    warnings: result.warnings.map((warning) => present(input.prefix, warning)),
    asset_refs: result.asset_refs.map((ref) => ({
      asset_id: ref.asset_id,
      field: fieldOf(input.prefix, ref.path),
      block_type: ref.block_type,
    })),
    entity_refs: result.entity_refs.map((ref) => ({
      entity_type: ref.entity_type,
      id: ref.id,
      field: fieldOf(input.prefix, ref.path),
    })),
  };
}

function rejection(prefix: string, issues: readonly Issue[]): ApiError {
  const items = issues.map((issue) => item(prefix, issue));
  const first = issues[0];
  const status = first && (STATUS[first.code] ?? 422);
  return new ApiError(
    items.map((entry, index): ErrorItemInput => {
      const code = issues[index]?.code ?? entry.code;
      return isStandardErrorCode(code) && STANDARD.has(code)
        ? { code, field: entry.field, ...(entry.details ? { details: entry.details } : {}) }
        : { ...entry, message: entry.message ?? code };
    }),
    { status: status ?? 422 },
  );
}
