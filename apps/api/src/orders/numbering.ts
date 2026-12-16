import { orderError, renderNumber, sequenceKey } from '@commerce/contracts';
import { db, type schema, sql } from '@commerce/db';
import type { NumberSequences } from '../store-settings/ports.js';
import type { StoreNumbering } from './ports.js';

// F18 §8.17 number allocation over `order_number_sequence` (§5.15). One upsert per number, in the
// business transaction: the sequence row lock serializes concurrent allocations, and a rollback is
// the only way to leave a gap. F05 reads where a sequence stands through `NumberSequences`.

/** Kinds with a sequence row (fulfillments count on the order, §8.17). */
export type SequenceKind = schema.OrderSequenceKind;

export type AllocationContext = {
  numbering: StoreNumbering;
  /** Non-production environments prefix every number (F05 §5.1.2). */
  environmentKind: string;
  at: Date;
  channelId?: string;
  channelCode?: string;
};

/** Collision retries before NUMBER_FORMAT_COLLISION (§8.17). */
const MAX_ATTEMPTS = 5;

/** The next value of a sequence; the first value is the format's `start`. */
async function nextValue(
  kind: SequenceKind,
  key: { scopeKey: string; periodKey: string },
  start: number,
): Promise<number> {
  const found = await db.execute<{ seq: string }>(sql`
    insert into order_number_sequence (kind, scope_key, period_key, next_value)
    values (${kind}, ${key.scopeKey}, ${key.periodKey}, ${start + 1})
    on conflict (environment_id, kind, scope_key, period_key) do update
      set next_value = greatest(order_number_sequence.next_value, ${start}) + 1, updated_at = now()
    returning (next_value - 1)::text as seq`);
  return Number(found.rows[0]?.seq);
}

/** Where a number of `kind` will come from in the current period, without allocating it. */
export function sequenceKeyOf(kind: SequenceKind, context: AllocationContext) {
  const spec = context.numbering.formats[kind as keyof schema.NumberFormats];
  return {
    spec,
    key: sequenceKey(spec, {
      at: context.at,
      timeZone: context.numbering.timeZone,
      ...(context.channelId === undefined ? {} : { channelId: context.channelId }),
    }),
  };
}

export function renderWithPrefix(format: string, seq: number, context: AllocationContext): string {
  const rendered = renderNumber(format, {
    seq,
    at: context.at,
    timeZone: context.numbering.timeZone,
    ...(context.channelCode === undefined ? {} : { channelCode: context.channelCode }),
  });
  const prefix =
    context.environmentKind === 'production' ? '' : (context.numbering.nonProductionPrefix ?? '');
  return `${prefix}${rendered}`;
}

/**
 * `allocate_number(kind, o)` of §8.17. `taken` tells whether a rendered number is already used
 * (a format change can produce one); the allocator then moves on, at most five times.
 */
export async function allocateNumber(
  kind: SequenceKind,
  context: AllocationContext,
  taken: (number: string) => Promise<boolean>,
): Promise<string> {
  const { spec, key } = sequenceKeyOf(kind, context);
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
    const seq = await nextValue(kind, key, spec.start);
    const number = renderWithPrefix(spec.format, seq, context);
    if (!(await taken(number))) return number;
  }
  throw orderError('NUMBER_FORMAT_COLLISION', undefined, { kind });
}

/** The F05 `NumberSequences` port over the sequence table (F05 `preview_number`, BR-F05-04). */
export class OrderNumberSequences implements NumberSequences {
  async lastAllocated(key: { kind: string; scopeKey: string; periodKey: string }) {
    const found = await db.execute<{ last: string | null }>(sql`
      select (next_value - 1)::text as last from order_number_sequence
      where kind = ${key.kind} and scope_key = ${key.scopeKey} and period_key = ${key.periodKey}`);
    return Number(found.rows[0]?.last ?? 0);
  }

  async highestAllocated(kind: string) {
    const found = await db.execute<{ last: string | null }>(sql`
      select (max(next_value) - 1)::text as last from order_number_sequence where kind = ${kind}`);
    return Number(found.rows[0]?.last ?? 0);
  }
}
