import type { ListColumn, AnyListDefinition } from './definition';
import { listMessages } from './messages';

export function defaultColumnKeys(definition: AnyListDefinition): string[] {
  const defaults = definition.columns
    .filter((column) => column.default)
    .map((column) => column.key);
  return defaults.length > 0 ? defaults : definition.columns.map((column) => column.key);
}

/** A user-added `metadata.<key>` column (F25 12.5 "Add metadata column"). */
export function metadataColumn(key: string): ListColumn {
  return { key, label: listMessages.value, labelText: key, type: 'text' };
}

/** The visible columns in order; keys the definition does not know become metadata columns. */
export function resolveColumns(
  definition: AnyListDefinition,
  visible: readonly string[],
): ListColumn[] {
  const known = new Map(definition.columns.map((column) => [column.key, column]));
  return visible.flatMap((key) => {
    const column = known.get(key);
    if (column) return [column];
    return definition.metadataColumns && key.startsWith('metadata.') ? [metadataColumn(key)] : [];
  });
}
