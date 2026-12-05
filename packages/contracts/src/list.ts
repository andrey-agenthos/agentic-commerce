import { z } from 'zod';
import { ApiError } from './errors.js';
import {
  parsePredicate,
  type ComparisonOp,
  type FilterFields,
  type Predicate,
} from './predicate.js';

/**
 * Lists, filters and sorting (F04 §9.3.3) and optimistic locking (BR-F04-41). Every `*.list`
 * operation takes `listInput(...)` and returns `listOutput(item)`; the handler calls
 * `resolveList` to get a validated filter and sort, then pages with the keyset helpers in
 * `apps/api/src/lists`.
 */

export const MAX_PAGE_SIZE = 100;
export const DEFAULT_PAGE_SIZE = 50;
export const MAX_SORT_KEYS = 3;

const COMPARABLE: readonly ComparisonOp[] = ['eq', 'neq', 'in', 'nin'];
const ORDERED: readonly ComparisonOp[] = ['gt', 'gte', 'lt', 'lte', 'between'];

/** Fields every list supports (§9.3.3). `metadata.<key>` is exact match only. */
export const UNIVERSAL_FILTER_FIELDS: FilterFields = {
  id: ['eq', 'in'],
  external_reference: ['eq', 'in'],
  created_at: ORDERED,
  updated_at: ORDERED,
  'metadata.*': ['eq'],
};

export const SortKeySchema = z.object({
  field: z.string().min(1),
  direction: z.enum(['asc', 'desc']).default('asc'),
  nulls: z.enum(['first', 'last']).default('last'),
});
export type SortKey = z.infer<typeof SortKeySchema>;

const JsonObject = z.record(z.string(), z.unknown());

const ListInputBase = z.object({
  first: z.coerce.number().int().min(1).max(MAX_PAGE_SIZE).default(DEFAULT_PAGE_SIZE),
  after: z.string().min(1).max(2048).optional(),
  filter: z.union([JsonObject, z.string().max(8192)]).optional(),
  sort: z.union([z.array(SortKeySchema).max(MAX_SORT_KEYS), z.string().max(1024)]).optional(),
  search: z.string().min(1).max(200).optional(),
  channel: z.string().min(1).max(100).optional(),
  locale: z.string().min(2).max(35).optional(),
  include_total: z
    .union([z.boolean(), z.enum(['true', 'false'])])
    .transform((value) => value === true || value === 'true')
    .default(false),
});

/**
 * Input of a list operation. `filter` and `sort` are objects in a body and JSON text in a GET
 * query string, so both forms are accepted here and `resolveList` parses the text.
 * `extra` adds module fields (`status`, …).
 */
export function listInput(): typeof ListInputBase;
export function listInput<Shape extends z.ZodRawShape>(
  extra: Shape,
): ReturnType<typeof ListInputBase.extend<Shape>>;
export function listInput(extra: z.ZodRawShape = {}) {
  return ListInputBase.extend(extra);
}

export const PageInfoSchema = z.object({
  has_next_page: z.boolean(),
  has_previous_page: z.boolean(),
  start_cursor: z.string().nullable(),
  end_cursor: z.string().nullable(),
});
export type PageInfo = z.infer<typeof PageInfoSchema>;

export function listOutput<Item extends z.ZodType>(item: Item) {
  return z.object({
    items: z.array(item),
    page_info: PageInfoSchema,
    total_count: z.number().int().nonnegative().optional(),
    total_count_is_estimate: z.boolean().optional(),
  });
}

/** What a list operation declares about itself. */
export type ListSpec = {
  /** Filterable fields and their operators; the universal fields are added. */
  filters?: FilterFields;
  /** Sortable fields. `id` always works and ends every sort as the tiebreaker. */
  sortable: readonly string[];
  /** Used when the caller sends no sort. Default `[{ field: 'id' }]`. */
  defaultSort?: readonly Partial<SortKey>[];
};

export type ResolvedList = {
  first: number;
  after: string | undefined;
  filter: Predicate | undefined;
  /** Never empty; the last key is `id`. */
  sort: SortKey[];
  search: string | undefined;
  includeTotal: boolean;
};

function parseJsonText(text: string, field: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new ApiError({ code: 'INVALID_FORMAT', field, details: { format: 'json' } });
  }
}

/** Normalizes the sort: validates the fields, rejects repeats and appends the `id` tiebreaker. */
export function resolveSort(
  input: unknown,
  spec: Pick<ListSpec, 'sortable' | 'defaultSort'>,
): SortKey[] {
  let raw: unknown = input;
  if (typeof raw === 'string') raw = parseJsonText(raw, 'sort');
  const parsed =
    raw === undefined ? undefined : z.array(SortKeySchema).max(MAX_SORT_KEYS).safeParse(raw);
  if (parsed && !parsed.success) {
    throw new ApiError({ code: 'INVALID', field: 'sort', details: { reason: 'invalid_sort' } });
  }
  const keys: SortKey[] =
    parsed?.data ?? (spec.defaultSort ?? []).map((key) => SortKeySchema.parse(key));
  const allowed = new Set([...spec.sortable, 'id']);
  const seen = new Set<string>();
  keys.forEach((key, index) => {
    if (!allowed.has(key.field)) {
      throw new ApiError({
        code: 'INVALID',
        field: `sort[${String(index)}].field`,
        details: { reason: 'field_not_sortable', allowed: [...allowed] },
      });
    }
    if (seen.has(key.field)) {
      throw new ApiError({
        code: 'INVALID',
        field: `sort[${String(index)}].field`,
        details: { reason: 'repeated_sort_field' },
      });
    }
    seen.add(key.field);
  });
  if (!seen.has('id')) keys.push(SortKeySchema.parse({ field: 'id' }));
  return keys;
}

export function resolveFilter(input: unknown, spec: Pick<ListSpec, 'filters'>) {
  if (input === undefined) return undefined;
  const raw = typeof input === 'string' ? parseJsonText(input, 'filter') : input;
  return parsePredicate(raw, { fields: { ...UNIVERSAL_FILTER_FIELDS, ...spec.filters } });
}

/** Validates the generic part of a list input against what the operation declares. */
export function resolveList(
  input: {
    first: number;
    after?: string | undefined;
    filter?: unknown;
    sort?: unknown;
    search?: string | undefined;
    include_total?: boolean | undefined;
  },
  spec: ListSpec,
): ResolvedList {
  return {
    first: input.first,
    after: input.after,
    filter: resolveFilter(input.filter, spec),
    sort: resolveSort(input.sort, spec),
    search: input.search,
    includeTotal: input.include_total ?? false,
  };
}

/** Operators most scalar columns allow; modules pick from these when declaring `filters`. */
export const FILTER_OPS = {
  comparable: COMPARABLE,
  ordered: ORDERED,
  text: [...COMPARABLE, 'contains', 'starts_with', 'ends_with'] as readonly ComparisonOp[],
  number: [...COMPARABLE, ...ORDERED] as readonly ComparisonOp[],
  flag: ['eq'] as readonly ComparisonOp[],
} as const;

// ---------------------------------------------------------------------------------------------
// Optimistic locking (BR-F04-41)

export const ExpectedVersionSchema = z.number().int().min(1);

/**
 * Reads `If-Match: W/"<version>"` (or `"<version>"`, or a bare number). Undefined when the
 * header is absent; `INVALID_FORMAT` when it is not a version. `*` means no condition.
 */
export function parseIfMatch(header: string | undefined): number | undefined {
  if (header === undefined || header.trim() === '*') return undefined;
  const match = /^\s*(?:W\/)?"?(\d+)"?\s*$/.exec(header);
  const version = match?.[1] === undefined ? Number.NaN : Number(match[1]);
  if (!Number.isSafeInteger(version) || version < 1) {
    throw new ApiError({ code: 'INVALID_FORMAT', field: 'If-Match' });
  }
  return version;
}

/** Throws `CONFLICT` with `details.current_version` when the caller's version is stale. */
export function assertExpectedVersion(current: number, expected: number | undefined): void {
  if (expected !== undefined && expected !== current) {
    throw new ApiError({ code: 'CONFLICT', details: { current_version: current } });
  }
}

/** The weak ETag of a resource version, to return next to `version`. */
export function versionEtag(version: number): string {
  return `W/"${String(version)}"`;
}
