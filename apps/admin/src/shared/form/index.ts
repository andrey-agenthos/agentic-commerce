// The public surface of the detail/form framework (F25.6, 12.8–12.10).
export { Card, useCardState } from './card';
export { ConflictDialog } from './conflict-dialog';
export { CheckboxField } from './checkbox-field';
export { DetailList, DetailSheet } from './detail-sheet';
export { Field } from './field';
export { SelectField, SwitchField, TextField } from './fields';
export { EntitySurface } from './entity-surface';
export { DetailForm } from './detail-form';
export { DetailHeader, DetailLayout, type Crumb } from './detail-layout';
export { toFormPath, mapApiErrors, type MappedErrors } from './error-mapping';
export { HistoryPanel } from './history-panel';
export { historyListStub, type HistoryEntry } from './history-op';
export { MetadataEditor } from './metadata-editor';
export {
  METADATA_LIMITS,
  appNamespaceOf,
  checkEntries,
  entriesFromObject,
  entriesToObject,
  type MetadataEntry,
} from './metadata';
export { MAP_ENTRIES, changedFields, deepEqual, threeWayMerge, type MergeResult } from './merge';
export { formMessages } from './messages';
export { SaveBar } from './save-bar';
export { UnsavedChangesDialog, useUnsavedGuard } from './unsaved-guard';
export {
  useDetailForm,
  type ConflictState,
  type DetailFormOptions,
  type SaveRequest,
  type VersionedResource,
} from './use-detail-form';
