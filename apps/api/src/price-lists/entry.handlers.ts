// F12 §5.8, §9.5 price list entries (tiers): list, upsert (≤ 500 per request), delete. BR-F12-51,
// BR-F12-55; limits of §14 (200 000 entries per list, 20 tiers per target).
import {
  ApiError,
  PRICE_LIST_ERRORS,
  decodePublicId,
  priceListError,
  encodePublicId,
  resolveList,
  type ListSpec,
  type PriceListEntry,
  type PriceListEntryInput,
  type PriceListErrorCode,
  type priceListEntryDelete,
  type priceListEntryList,
  type priceListEntryUpsert,
} from '@commerce/contracts';
import { db, schema, sql, type SQL } from '@commerce/db';
import { emit, environmentOf } from '../attributes/support.js';
import { predicateToSql, type FilterColumns } from '../attributes/sql-filter.js';
import type { OperationContext, OperationHandler } from '../gateway/handlers.js';
import { buildPage, keysetWhere, orderBy, type SortColumns } from '../lists/index.js';
import { entryPrice, fitsCurrency, formatDecimal, parseDecimal, type EntryRow } from './engine.js';
import { omnibusHook } from './omnibus.js';
import type { CatalogListing, CatalogVariant, PriceListDependencies } from './ports.js';
import type { PriceResolver } from './resolver.js';
import { toListRow } from './resolver.js';
import {
  audit,
  channelGate,
  findList,
  invalidateAfterCommit,
  listPublicId,
  type PriceListRow,
} from './support.js';

export const MAX_ENTRIES_PER_LIST = 200_000;
export const MAX_TIERS = 20;

type EntryRowFull = typeof schema.priceListEntry.$inferSelect;
type Problem = {
  code: string;
  field?: string;
  message?: string;
  details?: Record<string, unknown>;
};

const problem = (
  code: PriceListErrorCode,
  field?: string,
  details?: Record<string, unknown>,
): Problem => ({
  code,
  message: PRICE_LIST_ERRORS[code].message.source,
  ...(field === undefined ? {} : { field }),
  ...(details === undefined ? {} : { details }),
});

const uuids = (ids: readonly string[]): SQL =>
  sql.join(
    ids.map((id) => sql`${id}::uuid`),
    sql`, `,
  );

const LIST_SPEC: ListSpec = {
  filters: {
    variant_id: ['eq', 'in'],
    product_id: ['eq', 'in'],
    min_quantity: ['eq', 'gt', 'gte', 'lt', 'lte', 'between'],
    price_amount: ['eq', 'gt', 'gte', 'lt', 'lte', 'between', 'is_null'],
  },
  sortable: ['created_at', 'min_quantity', 'price_amount'],
  defaultSort: [{ field: 'created_at' }],
};
const FILTER_COLUMNS: FilterColumns = {
  id: { expr: sql`id`, type: 'uuid' },
  created_at: { expr: sql`created_at`, type: 'timestamp' },
  updated_at: { expr: sql`updated_at`, type: 'timestamp' },
  variant_id: { expr: sql`variant_id`, type: 'uuid', prefix: 'var' },
  product_id: { expr: sql`product_id`, type: 'uuid', prefix: 'prd' },
  min_quantity: { expr: sql`min_quantity`, type: 'number' },
  price_amount: { expr: sql`price_amount`, type: 'number' },
};
const SORT_COLUMNS: SortColumns = {
  id: sql`id`,
  created_at: sql`created_at`,
  min_quantity: sql`min_quantity`,
  price_amount: sql`price_amount`,
};

/** A target of an entry: a variant or a product (raw uuids). */
export type Target = { variant_id: string | null; product_id: string | null };
const targetKey = (target: Target) => target.variant_id ?? target.product_id ?? '';

export type UpsertItem = PriceListEntryInput;

export type UpsertResult = {
  index: number;
  status: 'created' | 'updated' | 'unchanged' | 'failed';
  variant_id: string | null;
  product_id: string | null;
  min_quantity: number;
  error: Problem | null;
  warnings: Problem[];
};

/** Compares two numeric strings. */
const cmp = (a: string, b: string) => {
  const x = parseDecimal(a);
  const y = parseDecimal(b);
  return x < y ? -1 : x > y ? 1 : 0;
};

/** BR-F12-51: along increasing `min_quantity`, fixed prices and percents must not rise. */
export function tierProblem(
  tiers: readonly {
    min_quantity: number;
    price_amount: string | null;
    adjust_percent: string | null;
  }[],
): boolean {
  const sorted = [...tiers].sort((a, b) => a.min_quantity - b.min_quantity);
  for (let i = 1; i < sorted.length; i += 1) {
    const lower = sorted[i - 1];
    const higher = sorted[i];
    if (!lower || !higher) continue;
    if (lower.price_amount !== null && higher.price_amount !== null) {
      if (cmp(higher.price_amount, lower.price_amount) > 0) return true;
    } else if (lower.adjust_percent !== null && higher.adjust_percent !== null) {
      if (cmp(higher.adjust_percent, lower.adjust_percent) > 0) return true;
    }
  }
  return false;
}

/** The entry service, shared by the operations and the CSV import (F12.8). */
export function entryService(deps: PriceListDependencies) {
  const omnibus = omnibusHook(deps);
  async function decimalsOf(currency: string): Promise<number> {
    const [row] = await db
      .select({ decimals: schema.currency.decimals })
      .from(schema.currency)
      .where(sql`${schema.currency.code} = ${currency}`)
      .limit(1);
    return row?.decimals ?? 2;
  }

  /**
   * Validates and writes `items` into `list` (locked by the caller). Failed items are reported and
   * skipped. `strict` turns tier warnings into errors. With `dryRun` nothing is written.
   */
  async function upsert(
    context: OperationContext,
    list: PriceListRow,
    items: readonly UpsertItem[],
    options: { strict: boolean; dryRun?: boolean; fieldPrefix?: string },
  ): Promise<{
    results: UpsertResult[];
    created: number;
    updated: number;
    failed: number;
    variantIds: string[];
    productIds: string[];
  }> {
    const prefix = options.fieldPrefix ?? 'items';
    const decimals = await decimalsOf(list.currency);
    const results: UpsertResult[] = items.map((item, index) => ({
      index,
      status: 'failed',
      variant_id: null,
      product_id: null,
      min_quantity: item.min_quantity ?? 1,
      error: null,
      warnings: [],
    }));
    const fail = (index: number, p: Problem) => {
      const result = results[index];
      if (result && result.error === null) result.error = p;
    };

    // 1. Shape: one target, one value, amounts in the currency's decimals.
    const skus = new Set<string>();
    const variantRefs = new Map<number, string>();
    const productRefs = new Map<number, string>();
    items.forEach((item, index) => {
      const field = `${prefix}.${String(index)}`;
      const targets = [item.variant_id, item.sku, item.product_id].filter((v) => v !== undefined);
      if (targets.length !== 1) {
        fail(index, problem('ENTRY_TARGET_REQUIRED', field));
        return;
      }
      const hasPrice = item.price_amount !== undefined && item.price_amount !== null;
      const hasPercent = item.adjust_percent !== undefined && item.adjust_percent !== null;
      if (hasPrice === hasPercent) {
        fail(index, problem('ENTRY_VALUE_REQUIRED', field));
        return;
      }
      for (const key of ['price_amount', 'compare_at_amount'] as const) {
        const value = item[key];
        if (value !== undefined && value !== null && !fitsCurrency(value, decimals)) {
          fail(index, {
            code: 'INVALID',
            field: `${field}.${key}`,
            details: { reason: 'too_many_decimals', decimals },
          });
          return;
        }
      }
      if (
        hasPrice &&
        item.compare_at_amount &&
        cmp(item.compare_at_amount, item.price_amount as string) < 0
      ) {
        fail(index, {
          code: 'INVALID',
          field: `${field}.compare_at_amount`,
          details: { reason: 'below_price' },
        });
        return;
      }
      if (item.variant_id !== undefined) {
        const id = decodePublicId('var', item.variant_id);
        if (id === undefined) {
          fail(index, {
            code: 'INVALID',
            field: `${field}.variant_id`,
            details: { reason: 'invalid_id' },
          });
          return;
        }
        variantRefs.set(index, id);
      } else if (item.product_id !== undefined) {
        const id = decodePublicId('prd', item.product_id);
        if (id === undefined) {
          fail(index, {
            code: 'INVALID',
            field: `${field}.product_id`,
            details: { reason: 'invalid_id' },
          });
          return;
        }
        productRefs.set(index, id);
      } else if (item.sku !== undefined) skus.add(item.sku);
    });

    // 2. Targets exist (F07) and are not gift cards (BR-F12-55).
    const bySku = await deps.catalog.variantsBySku([...skus]);
    const variants = await deps.catalog.variants([...new Set(variantRefs.values())]);
    const products = await deps.catalog.products([...new Set(productRefs.values())]);
    const targets = new Map<number, Target>();
    const variantOf = new Map<number, CatalogVariant>();
    items.forEach((item, index) => {
      if (results[index]?.error) return;
      const field = `${prefix}.${String(index)}`;
      if (item.sku !== undefined) {
        const found = bySku.get(item.sku);
        if (!found) {
          fail(index, { code: 'NOT_FOUND', field: `${field}.sku` });
          return;
        }
        variantOf.set(index, found);
        targets.set(index, { variant_id: found.variant_id, product_id: null });
      } else if (variantRefs.has(index)) {
        const found = variants.get(variantRefs.get(index) as string);
        if (!found) {
          fail(index, { code: 'NOT_FOUND', field: `${field}.variant_id` });
          return;
        }
        variantOf.set(index, found);
        targets.set(index, { variant_id: found.variant_id, product_id: null });
      } else {
        const found = products.get(productRefs.get(index) as string);
        if (!found) {
          fail(index, { code: 'NOT_FOUND', field: `${field}.product_id` });
          return;
        }
        if (found.is_gift_card) {
          fail(index, problem('GIFT_CARD_NOT_PRICEABLE', field));
          return;
        }
        targets.set(index, { variant_id: null, product_id: found.product_id });
      }
      const variant = variantOf.get(index);
      if (variant?.is_gift_card) fail(index, problem('GIFT_CARD_NOT_PRICEABLE', field));
    });

    // 3. Duplicates within the request.
    const seen = new Map<string, number>();
    for (const [index, target] of targets) {
      if (results[index]?.error) continue;
      const key = `${targetKey(target)}:${String(items[index]?.min_quantity ?? 1)}`;
      if (seen.has(key)) {
        fail(index, {
          code: 'UNIQUE',
          field: `${prefix}.${String(index)}`,
          details: { duplicate_of: seen.get(key) },
        });
        continue;
      }
      seen.set(key, index);
    }

    // 4. Merge with the stored tiers and check them (BR-F12-51, ≤ 20 tiers).
    const live = [...targets.entries()].filter(([index]) => !results[index]?.error);
    const variantTargets = [
      ...new Set(live.flatMap(([, t]) => (t.variant_id ? [t.variant_id] : []))),
    ];
    const productTargets = [
      ...new Set(live.flatMap(([, t]) => (t.product_id ? [t.product_id] : []))),
    ];
    const stored: EntryRowFull[] =
      variantTargets.length + productTargets.length === 0
        ? []
        : await db
            .select()
            .from(schema.priceListEntry)
            .where(
              sql`${schema.priceListEntry.price_list_id} = ${list.id} and (
                ${variantTargets.length ? sql`${schema.priceListEntry.variant_id} in (${uuids(variantTargets)})` : sql`false`}
                or ${productTargets.length ? sql`${schema.priceListEntry.product_id} in (${uuids(productTargets)})` : sql`false`})`,
            );
    type Tier = {
      min_quantity: number;
      price_amount: string | null;
      adjust_percent: string | null;
    };
    const tiers = new Map<string, Map<number, Tier>>();
    const storedByKey = new Map<string, EntryRowFull>();
    for (const row of stored) {
      const key = targetKey(row);
      const map = tiers.get(key) ?? new Map<number, Tier>();
      map.set(row.min_quantity, row);
      tiers.set(key, map);
      storedByKey.set(`${key}:${String(row.min_quantity)}`, row);
    }
    const normalized = (value: string | null | undefined) =>
      value === null || value === undefined ? null : formatDecimal(parseDecimal(value), 4);
    // Items join their target's tiers in min_quantity order; an item that breaks the order (or the
    // tier limit) is the one that fails, so the rest of the request is still saved.
    const ordered = [...live].sort(
      ([a], [b]) => (items[a]?.min_quantity ?? 1) - (items[b]?.min_quantity ?? 1),
    );
    for (const [index, target] of ordered) {
      const item = items[index] as UpsertItem;
      const field = `${prefix}.${String(index)}`;
      const key = targetKey(target);
      const map = tiers.get(key) ?? new Map<number, Tier>();
      tiers.set(key, map);
      const minQuantity = item.min_quantity ?? 1;
      const previous = map.get(minQuantity);
      map.set(minQuantity, {
        min_quantity: minQuantity,
        price_amount: normalized(item.price_amount),
        adjust_percent: normalized(item.adjust_percent),
      });
      const revert = () => {
        if (previous) map.set(minQuantity, previous);
        else map.delete(minQuantity);
      };
      if (map.size > MAX_TIERS) {
        fail(index, problem('TIER_LIMIT_EXCEEDED', field, { max: MAX_TIERS }));
        revert();
        continue;
      }
      if (tierProblem([...map.values()])) {
        const p = problem('TIER_PRICE_NOT_DESCENDING', field);
        if (options.strict) {
          fail(index, p);
          revert();
        } else results[index]?.warnings.push(p);
      }
    }

    // 5. Warning: not listed in any channel of the list currency (the entry is unused until then).
    const okVariants = live.filter(([index]) => !results[index]?.error);
    const listed = await deps.catalog.listedInCurrency(
      list.currency,
      okVariants.flatMap(([, t]) => (t.variant_id ? [t.variant_id] : [])),
    );
    for (const [index, target] of okVariants) {
      if (target.variant_id && !listed.has(target.variant_id))
        results[index]?.warnings.push(
          problem('VARIANT_NOT_IN_CURRENCY_CHANNEL', `${prefix}.${String(index)}`),
        );
    }

    // 6. Write.
    const actor = context.principal.actor;
    let created = 0;
    let updated = 0;
    const inserts: (typeof schema.priceListEntry.$inferInsert)[] = [];
    const touchedVariants = new Set<string>();
    const touchedProducts = new Set<string>();
    for (const [index, target] of okVariants) {
      const result = results[index] as UpsertResult;
      if (result.error) continue;
      const item = items[index] as UpsertItem;
      const minQuantity = item.min_quantity ?? 1;
      result.variant_id = target.variant_id;
      result.product_id = target.product_id;
      const existing = storedByKey.get(`${targetKey(target)}:${String(minQuantity)}`);
      const next = {
        price_amount: normalized(item.price_amount),
        adjust_percent: normalized(item.adjust_percent),
        compare_at_amount: normalized(item.compare_at_amount),
      };
      if (target.variant_id) touchedVariants.add(target.variant_id);
      if (target.product_id) touchedProducts.add(target.product_id);
      if (existing) {
        const same =
          normalized(existing.price_amount) === next.price_amount &&
          normalized(existing.adjust_percent) === next.adjust_percent &&
          normalized(existing.compare_at_amount) === next.compare_at_amount;
        if (same) {
          result.status = 'unchanged';
          continue;
        }
        result.status = 'updated';
        updated += 1;
        if (!options.dryRun) {
          await db
            .update(schema.priceListEntry)
            .set({
              ...next,
              updated_at: new Date(),
              updated_by_type: actor.type,
              updated_by_id: actor.id,
            })
            .where(sql`${schema.priceListEntry.id} = ${existing.id}`);
        }
      } else {
        result.status = 'created';
        created += 1;
        inserts.push({
          price_list_id: list.id,
          variant_id: target.variant_id,
          product_id: target.product_id,
          min_quantity: minQuantity,
          ...next,
          currency: list.currency,
          created_by_type: actor.type,
          created_by_id: actor.id,
          updated_by_type: actor.type,
          updated_by_id: actor.id,
        });
      }
    }
    if (list.entry_count + created > MAX_ENTRIES_PER_LIST) {
      throw priceListError('PRICE_LIST_ENTRY_LIMIT', 'items', { max: MAX_ENTRIES_PER_LIST });
    }
    if (!options.dryRun) {
      for (let start = 0; start < inserts.length; start += 1000) {
        await db.insert(schema.priceListEntry).values(inserts.slice(start, start + 1000));
      }
      if (created > 0) {
        await db
          .update(schema.priceList)
          .set({ entry_count: sql`${schema.priceList.entry_count} + ${created}` })
          .where(sql`${schema.priceList.id} = ${list.id}`);
      }
    }
    for (const result of results) {
      if (result.status === 'failed') continue;
      if (result.variant_id) result.variant_id = encodePublicId('var', result.variant_id);
      if (result.product_id) result.product_id = encodePublicId('prd', result.product_id);
    }
    return {
      results,
      created,
      updated,
      failed: results.filter((r) => r.status === 'failed').length,
      variantIds: [...touchedVariants],
      productIds: [...touchedProducts],
    };
  }

  /** `price_list.entries_changed` (one per request) and the audit entry. */
  async function announce(
    context: OperationContext,
    list: PriceListRow,
    change: { upserted: number; deleted: number; variantIds: string[]; productIds: string[] },
    operation: string,
  ): Promise<void> {
    if (change.upserted + change.deleted === 0) return;
    // §8.11: a live consumer-facing list records the new prices of the variants it touched.
    await omnibus.entriesChanged(list, change, deps.now());
    await emit(context, 'price_list.entries_changed', list.id, {
      price_list_id: listPublicId(list.id),
      upserted: change.upserted,
      deleted: change.deleted,
      variant_ids: change.variantIds.slice(0, 100).map((id) => encodePublicId('var', id)),
      product_ids: change.productIds.slice(0, 100).map((id) => encodePublicId('prd', id)),
      truncated: change.variantIds.length > 100 || change.productIds.length > 100,
    });
    await audit(deps, context, {
      operation,
      action: 'execute',
      resource: { type: 'price_list', id: list.id, display: list.name },
      before: null,
      after: { upserted: change.upserted, deleted: change.deleted },
    });
    invalidateAfterCommit(context);
  }

  /** Deletes entries by condition; keeps `entry_count` right. */
  async function deleteWhere(list: PriceListRow, condition: SQL): Promise<EntryRowFull[]> {
    const deleted = await db
      .delete(schema.priceListEntry)
      .where(sql`${schema.priceListEntry.price_list_id} = ${list.id} and ${condition}`)
      .returning();
    if (deleted.length > 0) {
      await db
        .update(schema.priceList)
        .set({ entry_count: sql`greatest(${schema.priceList.entry_count} - ${deleted.length}, 0)` })
        .where(sql`${schema.priceList.id} = ${list.id}`);
    }
    return deleted;
  }

  return { upsert, announce, deleteWhere, decimalsOf };
}

const toEntryInput = (row: EntryRowFull): EntryRow => ({
  id: row.id,
  price_list_id: row.price_list_id,
  variant_id: row.variant_id,
  product_id: row.product_id,
  min_quantity: row.min_quantity,
  price_amount: row.price_amount,
  adjust_percent: row.adjust_percent,
  compare_at_amount: row.compare_at_amount,
});

export function entryHandlers(deps: PriceListDependencies, resolver: PriceResolver) {
  const service = entryService(deps);

  const list: OperationHandler<typeof priceListEntryList> = async (input, context) => {
    environmentOf(context);
    const gate = channelGate(deps, context);
    const priceList = await findList(input.price_list_id, { field: 'price_list_id' });
    await gate.assertReadable(priceList);
    const spec = resolveList(input, LIST_SPEC);
    const cursorQuery = {
      op: 'price_list_entry.list',
      list: priceList.id,
      filter: input.filter ?? null,
      search: spec.search,
      sort: spec.sort,
      has_tiers: input.has_tiers ?? null,
    };
    const after = spec.after ? context.cursors.verify(spec.after, cursorQuery) : undefined;
    const conditions: SQL[] = [
      sql`price_list_id = ${priceList.id}::uuid`,
      predicateToSql(spec.filter, FILTER_COLUMNS),
    ];
    if (spec.search) {
      const found = await deps.catalog.search(spec.search, 1000);
      const v = found.variant_ids.length
        ? sql`variant_id in (${uuids(found.variant_ids)})`
        : sql`false`;
      const p = found.product_ids.length
        ? sql`product_id in (${uuids(found.product_ids)})`
        : sql`false`;
      conditions.push(sql`(${v} or ${p})`);
    }
    if (input.has_tiers !== undefined) {
      const tiered = sql`(select count(*) from price_list_entry o where o.price_list_id = price_list_entry.price_list_id
        and coalesce(o.variant_id, o.product_id) = coalesce(price_list_entry.variant_id, price_list_entry.product_id)) > 1`;
      conditions.push(input.has_tiers ? tiered : sql`not ${tiered}`);
    }
    const base = sql.join(conditions, sql` and `);
    const found = await db.execute<EntryRowFull>(sql`
      select id, created_at, min_quantity, price_amount from price_list_entry
      where ${base} and ${after ? keysetWhere(spec.sort, after, SORT_COLUMNS) : sql`true`}
      order by ${orderBy(spec.sort, SORT_COLUMNS)}
      limit ${spec.first + 1}`);
    const page = buildPage(found.rows, spec, cursorQuery, context.cursors);
    let total: number | undefined;
    if (spec.includeTotal) {
      const counted = await db.execute<{ n: string }>(
        sql`select count(*)::text as n from price_list_entry where ${base}`,
      );
      total = Number(counted.rows[0]?.n ?? 0);
    }
    const ids = page.items.map((item) => item.id);
    const rows =
      ids.length === 0
        ? []
        : await db
            .select()
            .from(schema.priceListEntry)
            .where(sql`${schema.priceListEntry.id} in (${uuids(ids)})`);
    const byId = new Map(rows.map((row) => [row.id, row]));
    const ordered = ids.flatMap((id) => {
      const row = byId.get(id);
      return row ? [row] : [];
    });

    // Summaries (F07) and the base/effective price in the reference channel.
    const variantIds = [
      ...new Set(ordered.flatMap((row) => (row.variant_id ? [row.variant_id] : []))),
    ];
    const productIds = [
      ...new Set(ordered.flatMap((row) => (row.product_id ? [row.product_id] : []))),
    ];
    const variants = await deps.catalog.variants(variantIds);
    const products = await deps.catalog.products(productIds);
    const channelRef =
      input.channel_id ??
      (priceList.channel_id ? encodePublicId('chn', priceList.channel_id) : null);
    const channel = channelRef ? await resolver.channel(channelRef, 'channel_id') : null;
    if (channel) await gate.assertChannel(channel.id, 'channel_id');
    const listings = channel
      ? await deps.catalog.listings(channel.id, variantIds)
      : new Map<string, CatalogListing>();
    const listRow = toListRow(priceList);
    const decimals = channel?.decimals ?? (await service.decimalsOf(priceList.currency));
    const items: PriceListEntry[] = ordered.map((row) => {
      const variant = row.variant_id ? variants.get(row.variant_id) : undefined;
      const listing = row.variant_id ? listings.get(row.variant_id) : undefined;
      const effective =
        listing && channel && channel.currency === priceList.currency
          ? entryPrice(listRow, toEntryInput(row), listing, decimals)
          : row.price_amount === null
            ? null
            : parseDecimal(row.price_amount);
      return {
        id: row.id,
        variant_id: row.variant_id ? encodePublicId('var', row.variant_id) : null,
        product_id: row.product_id ? encodePublicId('prd', row.product_id) : null,
        sku: variant?.sku ?? null,
        product_name:
          variant?.product_name ??
          (row.product_id ? (products.get(row.product_id)?.name ?? null) : null),
        variant_name: variant?.name ?? null,
        min_quantity: row.min_quantity,
        price_amount:
          row.price_amount === null
            ? null
            : formatDecimal(parseDecimal(row.price_amount), decimals),
        adjust_percent: row.adjust_percent,
        compare_at_amount:
          row.compare_at_amount === null
            ? null
            : formatDecimal(parseDecimal(row.compare_at_amount), decimals),
        currency: row.currency,
        base_price: listing?.price ? formatDecimal(parseDecimal(listing.price), decimals) : null,
        effective_price: effective === null ? null : formatDecimal(effective, decimals),
        created_at: row.created_at.toISOString(),
        updated_at: row.updated_at.toISOString(),
      };
    });
    return {
      items,
      page_info: page.page_info,
      ...(total === undefined ? {} : { total_count: total }),
    };
  };

  const upsert: OperationHandler<typeof priceListEntryUpsert> = async (input, context) => {
    environmentOf(context);
    const gate = channelGate(deps, context);
    const priceList = await findList(input.price_list_id, { lock: true, field: 'price_list_id' });
    await gate.assertReadable(priceList);
    await gate.assertWritable(priceList.channel_id, 'price_list_id');
    const outcome = await service.upsert(context, priceList, input.items, {
      strict: input.strict ?? true,
    });
    await service.announce(
      context,
      priceList,
      {
        upserted: outcome.created + outcome.updated,
        deleted: 0,
        variantIds: outcome.variantIds,
        productIds: outcome.productIds,
      },
      'price_list_entry.upsert',
    );
    return {
      results: outcome.results,
      created: outcome.created,
      updated: outcome.updated,
      failed: outcome.failed,
    };
  };

  const remove: OperationHandler<typeof priceListEntryDelete> = async (input, context) => {
    environmentOf(context);
    const gate = channelGate(deps, context);
    const priceList = await findList(input.price_list_id, { lock: true, field: 'price_list_id' });
    await gate.assertReadable(priceList);
    await gate.assertWritable(priceList.channel_id, 'price_list_id');
    const conditions: SQL[] = [];
    const skus = (input.items ?? []).flatMap((item) => (item.sku ? [item.sku] : []));
    const bySku = await deps.catalog.variantsBySku(skus);
    for (const [index, item] of (input.items ?? []).entries()) {
      const field = `items.${String(index)}`;
      const targets = [item.variant_id, item.sku, item.product_id].filter((v) => v !== undefined);
      if (targets.length !== 1) throw priceListError('ENTRY_TARGET_REQUIRED', field);
      let column: SQL;
      if (item.variant_id !== undefined) {
        const id = decodePublicId('var', item.variant_id);
        if (!id)
          throw new ApiError({
            code: 'INVALID',
            field: `${field}.variant_id`,
            details: { reason: 'invalid_id' },
          });
        column = sql`variant_id = ${id}::uuid`;
      } else if (item.product_id !== undefined) {
        const id = decodePublicId('prd', item.product_id);
        if (!id)
          throw new ApiError({
            code: 'INVALID',
            field: `${field}.product_id`,
            details: { reason: 'invalid_id' },
          });
        column = sql`product_id = ${id}::uuid`;
      } else {
        const found = bySku.get(item.sku as string);
        if (!found) throw new ApiError({ code: 'NOT_FOUND', field: `${field}.sku` });
        column = sql`variant_id = ${found.variant_id}::uuid`;
      }
      conditions.push(
        item.min_quantity === undefined
          ? column
          : sql`(${column} and min_quantity = ${item.min_quantity})`,
      );
    }
    const all = (input.all_for_variants ?? []).map((ref, index) => {
      const id = decodePublicId('var', ref);
      if (!id)
        throw new ApiError({
          code: 'INVALID',
          field: `all_for_variants.${String(index)}`,
          details: { reason: 'invalid_id' },
        });
      return id;
    });
    if (all.length > 0) conditions.push(sql`variant_id in (${uuids(all)})`);
    if (conditions.length === 0) return { deleted: 0 };
    const deleted = await service.deleteWhere(priceList, sql`(${sql.join(conditions, sql` or `)})`);
    await service.announce(
      context,
      priceList,
      {
        upserted: 0,
        deleted: deleted.length,
        variantIds: [
          ...new Set(deleted.flatMap((row) => (row.variant_id ? [row.variant_id] : []))),
        ],
        productIds: [
          ...new Set(deleted.flatMap((row) => (row.product_id ? [row.product_id] : []))),
        ],
      },
      'price_list_entry.delete',
    );
    return { deleted: deleted.length };
  };

  return { list, upsert, remove };
}
