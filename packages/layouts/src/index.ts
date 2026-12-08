// F27.1: definitions and layout-document library (spec F27 §8.1–8.6). Pure: no database, no network.
// The same rules ship to storefront SDKs as `schema/definitions.schema.json` + `fixtures/` (conformance).
export * from './types.js';
export { canonicalJson, newNodeId, sha256 } from './util.js';
export {
  validateDefinitions,
  definitionsHash,
  parseAreas,
  areaNames,
  type DefinitionsResult,
} from './definitions.js';
export {
  validateDocument,
  publishedForm,
  seedDocument,
  switchSectionLayout,
  forEachNode,
  type ValidateOptions,
  type ValidateResult,
} from './document.js';
export {
  checkFieldSpecs,
  ASSET_KINDS,
  RICH_TEXT_ALLOWED,
  RICH_TEXT_EXCLUDED,
  type Reference,
} from './fields.js';
export {
  checkReferences,
  entityKey,
  type AssetFacts,
  type EntityFacts,
  type ReferenceFacts,
} from './references.js';
export {
  classifyChange,
  structureChangedZones,
  zoneStructure,
  type ChangeClass,
} from './classify.js';
export {
  translatablePaths,
  translatableEntries,
  fieldTranslatablePaths,
  sourceHash,
  type TranslatablePath,
  type TranslatableEntry,
} from './translations.js';
export { layoutTargetTag, type LayoutTagTarget } from './cache-tags.js';
export {
  checkCompatibility,
  type ChangeClassification,
  type CompatibilityChange,
  type CompatibilityReport,
  type AffectedLayout,
  type LayoutUsage,
} from './compat.js';
