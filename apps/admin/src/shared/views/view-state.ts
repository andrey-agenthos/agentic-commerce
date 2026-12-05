import type { SavedView, Scalar } from '@commerce/contracts';
import {
  chipsToFilterText,
  decodeFilter,
  decodeSort,
  encodeFilter,
  encodeSort,
  type FilterChip,
  type ListSearch,
  type ListState,
} from '../list/list-state';

/** `{status:{in:[…]}}` or `{and:[…]}` (the list operation's filter) back to chips; unknown shapes are dropped. */
export function filterObjectToChips(filter: Record<string, unknown>): FilterChip[] {
  const comparison = (entry: unknown): FilterChip[] => {
    if (typeof entry !== 'object' || entry === null) return [];
    return Object.entries(entry).flatMap(([field, body]) => {
      if (typeof body !== 'object' || body === null || Array.isArray(body)) return [];
      return Object.entries(body as Record<string, unknown>).map(([op, value]) => ({
        field,
        op: op as FilterChip['op'],
        value: value as Scalar | Scalar[],
      }));
    });
  };
  const and = filter['and'];
  if (Array.isArray(and)) return and.flatMap(comparison);
  return comparison(filter);
}

export function chipsToFilterObject(chips: readonly FilterChip[]): Record<string, unknown> {
  const text = chipsToFilterText(chips);
  return text === undefined ? {} : (JSON.parse(text) as Record<string, unknown>);
}

/** The list state a view stands for, as URL parameters. Empty text means "none", so it overrides a default. */
export function viewToSearch(view: SavedView): Partial<ListSearch> {
  const { definition } = view;
  const channel = definition.channel_ids?.join(',');
  return {
    view: view.id,
    filter: encodeFilter(filterObjectToChips(definition.filter)) ?? '',
    sort: encodeSort(definition.sort) ?? '',
    q: definition.search,
    ...(channel ? { channel } : {}),
  };
}

/** What `saved_view.create` stores for the list as it stands. */
export function stateToDefinition(
  state: ListState,
  extra: { columns?: readonly string[]; density?: 'comfortable' | 'compact' } = {},
): SavedView['definition'] {
  return {
    filter: chipsToFilterObject(state.chips),
    search: state.q,
    sort: [...state.sort],
    columns: (extra.columns ?? []).map((key) => ({ key })),
    ...(extra.density ? { density: extra.density } : {}),
    ...(state.channel ? { channel_ids: state.channel.split(',') } : {}),
  };
}

/** True when the list no longer matches the view it was opened from. */
export function isDirty(view: SavedView, state: ListState): boolean {
  const saved = viewToSearch(view);
  return (
    JSON.stringify(decodeFilter(saved.filter)) !== JSON.stringify(state.chips) ||
    JSON.stringify(decodeSort(saved.sort)) !== JSON.stringify(state.sort) ||
    (saved.q ?? '') !== state.q
  );
}

/** No filter, sort or search in the URL: a view (or the default) may supply them. */
export function isPristine(search: ListSearch): boolean {
  return (
    search.filter === undefined &&
    search.sort === undefined &&
    search.q === undefined &&
    search.channel === undefined
  );
}
