import type {
  EffectiveSearchSettings,
  Facet,
  SearchSettingsSection,
  SearchableField,
} from '@commerce/contracts';

/** The form of some settings sections plus, per section, whether the channel overrides it. */
export type SettingsValues = Partial<EffectiveSearchSettings> & {
  overrides: Partial<Record<SearchSettingsSection, boolean>>;
};

function cleanField(field: SearchableField): SearchableField {
  const { attribute_id: attributeId, ...rest } = field;
  return field.field === 'attribute' && attributeId ? { ...rest, attribute_id: attributeId } : rest;
}

/** Drops what the form keeps but the contract does not want (empty optionals, stale attribute ids). */
function cleanFacet(facet: Facet): Facet {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(facet)) {
    if (value === undefined) continue;
    if (key === 'attribute_id' && facet.source !== 'attribute') continue;
    if (value === '') {
      if (key === 'label') out[key] = null;
      continue;
    }
    out[key] = value;
  }
  return out as Facet;
}

/** The value a section is saved with. */
export function cleanSection(section: SearchSettingsSection, value: unknown): unknown {
  if (section === 'searchable_fields') return (value as SearchableField[]).map(cleanField);
  if (section === 'facets') return (value as Facet[]).map(cleanFacet);
  if (section === 'analyzer_overrides') {
    return Object.fromEntries(
      Object.entries(value as Record<string, string>).filter(([, analyzer]) => analyzer !== ''),
    );
  }
  return value;
}

/** Swaps two rows of a list (the up/down buttons that order fields, facets and pins). */
export function moved<T>(list: readonly T[], index: number, delta: -1 | 1): T[] {
  const target = index + delta;
  if (target < 0 || target >= list.length) return [...list];
  const next = [...list];
  const a = next[index] as T;
  next[index] = next[target] as T;
  next[target] = a;
  return next;
}
