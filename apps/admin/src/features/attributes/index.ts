// The public surface of the attributes feature (FE-02).
export { AttributesPage } from './pages/attributes-page';
export { AttributePage } from './pages/attribute-page';
export { AttributeCreatePage } from './pages/attribute-create-page';
export { AttributeGroupsPage } from './pages/attribute-groups-page';
export { attributeGroupsQuery, attributeQuery, valuesPageQuery } from './api/queries';
export { EditAttributeDialog } from './components/edit-attribute-dialog';
export { attributesMessages } from './lib/messages';
export { hasValues, kindOfParam } from './lib/input-types';
export { attributesList } from './lib/attributes-list';
export { parseBulk } from './components/bulk-add-dialog';
export { errorText, ImpactBody, ImpactSummary, useImpact } from './components/impact';
export { attributesBySlugQuery } from './api/queries';
export { slugOf } from './lib/attribute-form';
// The attribute field renderer (F06.11, §12.4), shared with the product, variant and type editors.
export {
  AttributeRenderer,
  validateAttributes,
  type AttributeRendererProps,
  type RendererGroup,
} from './components/renderer/attribute-renderer';
export { AttributeCell } from './components/renderer/attribute-cell';
export { AttributeFilter } from './components/renderer/attribute-filter';
export { AttributeEditor, type EditorContext } from './components/renderer/editors';
export { INPUT_TYPE_ICONS } from './lib/renderer/icons';
export { rendererMessages } from './lib/renderer/messages';
export { resolvePaste, type PasteChoice, type PasteResult } from './lib/renderer/paste';
export {
  emptyFilterValue,
  filterOperators,
  isFilterable,
  type FilterCondition,
  type FilterOperator,
  type FilterValue,
} from './lib/renderer/filter';
export { convertUnit, convertibleUnits } from './lib/renderer/units';
export { validateDraft, type Problem } from './lib/renderer/validate';
export {
  displayDraft,
  draftFromValue,
  emptyDraft,
  isEmptyDraft,
  satisfiesRequired,
  toAttributeEntry,
  toValueInput,
  type AssignedValue,
  type AttributeDraft,
  type ChoiceRef,
  type RendererAssignment,
} from './lib/renderer/value';
export { blocksFromDoc, docFromBlocks } from './lib/renderer/rich-text-blocks';
