// The platform's rich-text block model (F21 §8.1): catalog, normalization, plaintext projection,
// reference extraction and the HTML renderer. Pure: no database, no network. F07, F08, F19 and F21
// use it through the `rich_text.*` operations or by importing it.
export { BLOCK_TYPES, CUSTOM_BLOCK, LIMITS, isCatalogType, type BlockType } from './catalog.js';
export { BLOCK_ID, ENTITY_TYPES, isEntityId, isPublicId, newBlockId } from './ids.js';
export {
  decodeEntities,
  embedHostAllowed,
  EMBED_HOSTS,
  sanitizeInline,
  toPlain,
  validateHref,
} from './inline.js';
export {
  DOCUMENT_LIMITS,
  DOCUMENT_VERSION,
  normalizeDocument,
  RichTextError,
  type NormalizeOptions,
} from './normalize.js';
export { plaintextOf } from './plaintext.js';
export {
  FIELD_POLICIES,
  FIELD_POLICY_KEYS,
  type FieldPolicy,
  type FieldPolicyKey,
} from './policy.js';
export { checkReferences, entityKey, type AssetFacts, type ReferenceLookup } from './references.js';
export { IMAGE_SIZES, renderHtml, type RenderAsset, type RenderContext } from './render.js';
export type {
  AssetRef,
  Block,
  EntityRef,
  Issue,
  NormalizeResult,
  RichTextDocument,
  Warning,
} from './types.js';
export { markdownInline, markdownToBlocks } from './markdown.js';
