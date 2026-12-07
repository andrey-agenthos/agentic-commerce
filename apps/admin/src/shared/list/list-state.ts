import type { ComparisonOp, Scalar, SortKey } from '@commerce/contracts';
import { z } from 'zod';
import { DEFAULT_PAGE_SIZE, DEFAULT_PAGE_SIZES, type AnyListDefinition } from './definition';

/**
 * List state in the URL (F25 8.2): `?view=…&filter=<base64url json>&sort=-created_at&q=…&channel=…`.
 * The route's search schema; every value stays text so a shared link means the same thing.
 */
export const listSearchSchema = z.object({
  view: z.string().optional(),
  filter: z.string().optional(),
  sort: z.string().optional(),
  q: z.string().optional(),
  channel: z.string().optional(),
  after: z.string().optional(),
  size: z.string().optional(),
  /** The open detail sheet (an entity id), or `new` for the create dialog (F25 §12.8.1). */
  item: z.string().optional(),
  /** `1` with an `item` id: the edit dialog is open over its detail sheet. */
  edit: z.string().optional(),
});
export type ListSearch = z.infer<typeof listSearchSchema>;

/** One chip of the filter builder; the chips are ANDed (12.6). */
export type FilterChip = { field: string; op: ComparisonOp; value: Scalar | Scalar[] };

export type ListState = {
  q: string;
  /** What the URL says; empty means the operation's default sort. */
  sort: readonly Pick<SortKey, 'field' | 'direction'>[];
  chips: readonly FilterChip[];
  channel: string | undefined;
  after: string | undefined;
  size: number;
  view: string | undefined;
};

function toBase64Url(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
}

function fromBase64Url(text: string): string {
  const padded = text
    .replaceAll('-', '+')
    .replaceAll('_', '/')
    .padEnd(Math.ceil(text.length / 4) * 4, '=');
  const binary = atob(padded);
  return new TextDecoder().decode(Uint8Array.from(binary, (char) => char.charCodeAt(0)));
}

function isScalar(value: unknown): value is Scalar {
  return (
    value === null ||
    typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'boolean'
  );
}

const ChipSchema = z.object({
  field: z.string().min(1),
  op: z.string().min(1),
  value: z
    .unknown()
    .refine((value) => isScalar(value) || (Array.isArray(value) && value.every(isScalar))),
});

export function encodeFilter(chips: readonly FilterChip[]): string | undefined {
  return chips.length === 0 ? undefined : toBase64Url(JSON.stringify(chips));
}

/** A damaged `?filter=` shows no chips rather than breaking the page. */
export function decodeFilter(text: string | undefined): FilterChip[] {
  if (text === undefined || text === '') return [];
  try {
    const parsed = z.array(ChipSchema).safeParse(JSON.parse(fromBase64Url(text)));
    return parsed.success ? (parsed.data as FilterChip[]) : [];
  } catch {
    return [];
  }
}

/** The list operation's `filter`: one comparison, or `and` of several; JSON text for a GET query. */
export function chipsToFilterText(chips: readonly FilterChip[]): string | undefined {
  if (chips.length === 0) return undefined;
  const comparisons = chips.map((chip) => ({ [chip.field]: { [chip.op]: chip.value } }));
  return JSON.stringify(comparisons.length === 1 ? comparisons[0] : { and: comparisons });
}

/** `-created_at,name` ↔ keys: a leading `-` is descending. */
export function decodeSort(text: string | undefined): Pick<SortKey, 'field' | 'direction'>[] {
  if (text === undefined || text === '') return [];
  return text
    .split(',')
    .filter((part) => part !== '' && part !== '-')
    .slice(0, 3)
    .map((part) =>
      part.startsWith('-')
        ? { field: part.slice(1), direction: 'desc' as const }
        : { field: part, direction: 'asc' as const },
    );
}

export function encodeSort(
  sort: readonly Pick<SortKey, 'field' | 'direction'>[],
): string | undefined {
  return sort.length === 0
    ? undefined
    : sort.map((key) => `${key.direction === 'desc' ? '-' : ''}${key.field}`).join(',');
}

export function parseListState(search: ListSearch, definition: AnyListDefinition): ListState {
  const sizes = definition.pageSizes ?? DEFAULT_PAGE_SIZES;
  const requested = Number(search.size);
  return {
    q: search.q ?? '',
    sort: decodeSort(search.sort),
    chips: decodeFilter(search.filter),
    channel: search.channel || undefined,
    after: search.after || undefined,
    size: sizes.includes(requested) ? requested : DEFAULT_PAGE_SIZE,
    view: search.view || undefined,
  };
}

/** The signature of everything that changes the result set; selection and cursors reset with it. */
export function stateSignature(state: ListState): string {
  return JSON.stringify([state.q, state.sort, state.chips, state.channel, state.size]);
}

/** The list operation's input for a state (GET lists carry `filter` and `sort` as JSON text, F04 9.3.3). */
export function listInputFor(
  state: ListState,
  definition?: AnyListDefinition,
): Record<string, unknown> {
  const mapped = definition?.filterMapping?.(state.chips, {
    channel: state.channel?.split(',')[0],
  });
  const filter = chipsToFilterText(mapped?.filter ?? state.chips);
  return {
    ...definition?.fixedInput,
    ...mapped?.extra,
    first: state.size,
    include_total: true,
    ...(state.after ? { after: state.after } : {}),
    ...(filter ? { filter } : {}),
    ...(state.sort.length > 0 ? { sort: JSON.stringify(state.sort) } : {}),
    ...(state.q !== '' ? { search: state.q } : {}),
    ...(state.channel ? { channel: state.channel } : {}),
  };
}
