// F12.8: duplicate, CSV import and export of entries, bulk adjust (F12 §9.5, §9.8).
import {
  ApiError,
  decodePublicId,
  encodePublicId,
  PRICE_LIST_CSV_COLUMNS,
  priceListError,
  type AssigneeRef,
  type priceListBulkAdjust,
  type priceListDuplicate,
  type priceListExportEntries,
  type priceListImportEntries,
} from '@commerce/contracts';
import { db, schema, sql, type SQL } from '@commerce/db';
import { environmentOf } from '../attributes/support.js';
import type { OperationContext, OperationHandler } from '../gateway/handlers.js';
import { csvLine, parseCsv } from './csv.js';
import { applyPercent, formatDecimal, parseDecimal, psychologicalRound } from './engine.js';
import { entryService, type UpsertItem, type UpsertResult } from './entry.handlers.js';
import { priceListHandlers } from './list.handlers.js';
import type { PriceListDependencies } from './ports.js';
import {
  assignmentsOfList,
  audit,
  channelGate,
  findList,
  listPublicId,
  presentAssignment,
  presentDetail,
  scopeToApi,
  type PriceListRow,
} from './support.js';

/** Rows per import call (the request body limit is 1 MB; this keeps the work bounded too). */
export const MAX_IMPORT_ROWS = 50_000;
/** Row errors and warnings returned by an import. */
const MAX_REPORTED = 1000;
/** Items handed to the entry service at once; a target's tiers never straddle two batches. */
const BATCH = 2000;
const MONEY = /^\d{1,15}(\.\d{1,4})?$/;
const PERCENT = /^-?\d{1,4}(\.\d{1,4})?$/;

type RowProblem = {
  row: number;
  code: string;
  field?: string;
  details?: Record<string, unknown>;
};

const invalidContent = (reason: string, details: Record<string, unknown> = {}) =>
  new ApiError({ code: 'INVALID', field: 'content', details: { reason, ...details } });

async function lockWritable(deps: PriceListDependencies, context: OperationContext, ref: string) {
  environmentOf(context);
  const gate = channelGate(deps, context);
  const list = await findList(ref, { lock: true });
  await gate.assertReadable(list);
  await gate.assertWritable(list.channel_id, 'id');
  return list;
}

export function transferHandlers(deps: PriceListDependencies) {
  const service = entryService(deps);
  const lists = priceListHandlers(deps);

  // ---- duplicate ------------------------------------------------------------------------------

  const duplicate: OperationHandler<typeof priceListDuplicate> = async (input, context) => {
    environmentOf(context);
    const gate = channelGate(deps, context);
    const source = await findList(input.id);
    await gate.assertReadable(source);
    const assignments: AssigneeRef[] = input.copy_assignments
      ? (await assignmentsOfList(source.id)).map(presentAssignment).map((row) =>
          row.assignee_type === 'customer_group'
            ? { type: 'customer_group', id: row.customer_group_id as string }
            : row.assignee_type === 'customer'
              ? { type: 'customer', id: row.customer_id as string }
              : {
                  type: 'channel_audience',
                  audience_scope: row.audience_scope ?? 'everyone',
                },
        )
      : [];
    // The create operation validates, audits and emits `price_list.created`.
    const created = await lists.create(
      {
        name: input.name,
        ...(input.code === undefined ? {} : { code: input.code }),
        description: source.description,
        storefront_label: source.storefront_label,
        channel_id: source.channel_id === null ? null : encodePublicId('chn', source.channel_id),
        currency: source.currency,
        type: source.type,
        adjust_percent: source.adjust_percent,
        adjust_basis: source.adjust_basis,
        adjust_scope: scopeToApi(source.adjust_scope),
        rounding: source.rounding,
        tier_quantity_basis: source.tier_quantity_basis,
        priority: source.priority,
        cap_at_base_price: source.cap_at_base_price,
        allow_catalogue_promotions: source.allow_catalogue_promotions,
        promotion_policy: source.promotion_policy,
        allow_order_discounts: source.allow_order_discounts,
        report_as_discount: source.report_as_discount,
        compare_at_mode: source.compare_at_mode,
        is_consumer_facing: source.is_consumer_facing,
        valid_from: source.valid_from?.toISOString() ?? null,
        valid_until: source.valid_until?.toISOString() ?? null,
        metadata: source.metadata,
        private_metadata: source.private_metadata,
        assignments,
      },
      context,
    );
    if (input.copy_entries === false) return created;
    const target = await findList(created.id, { lock: true });
    const decimals = await service.decimalsOf(source.currency);
    const percent =
      input.adjust_entries_percent === undefined
        ? null
        : parseDecimal(input.adjust_entries_percent);
    const actor = context.principal.actor;
    const sourceEntries = await db
      .select()
      .from(schema.priceListEntry)
      .where(sql`${schema.priceListEntry.price_list_id} = ${source.id}`);
    // Fixed prices move by the percent, rounded to the currency; percent entries copy as they are.
    const copied = sourceEntries.map((row) => {
      let price = row.price_amount;
      let compareAt = row.compare_at_amount;
      if (price !== null && percent !== null) {
        const next = psychologicalRound(
          applyPercent(parseDecimal(price), percent),
          'none',
          decimals,
        );
        price = formatDecimal(next, 4);
        if (compareAt !== null && parseDecimal(compareAt) < next) compareAt = null;
      }
      return {
        price_list_id: target.id,
        variant_id: row.variant_id,
        product_id: row.product_id,
        min_quantity: row.min_quantity,
        price_amount: price,
        adjust_percent: row.adjust_percent,
        compare_at_amount: compareAt,
        currency: row.currency,
        created_by_type: actor.type,
        created_by_id: actor.id,
        updated_by_type: actor.type,
        updated_by_id: actor.id,
      };
    });
    for (let start = 0; start < copied.length; start += 1000)
      await db.insert(schema.priceListEntry).values(copied.slice(start, start + 1000));
    const count = copied.length;
    if (count === 0) return created;
    await db
      .update(schema.priceList)
      .set({ entry_count: count })
      .where(sql`${schema.priceList.id} = ${target.id}`);
    await service.announce(
      context,
      target,
      {
        upserted: count,
        deleted: 0,
        variantIds: copied.flatMap((row) => (row.variant_id ? [row.variant_id] : [])),
        productIds: copied.flatMap((row) => (row.product_id ? [row.product_id] : [])),
      },
      'price_list.duplicate',
    );
    const after = await findList(created.id);
    return presentDetail(after, deps.now());
  };

  // ---- import ---------------------------------------------------------------------------------

  const importEntries: OperationHandler<typeof priceListImportEntries> = async (input, context) => {
    const list = await lockWritable(deps, context, input.id);
    const dryRun = input.dry_run ?? false;
    const mode = input.mode ?? 'upsert';
    const table = parseCsv(input.content);
    const header = (table[0] ?? []).map((cell) => cell.trim().toLowerCase());
    for (const column of header)
      if (!(PRICE_LIST_CSV_COLUMNS as readonly string[]).includes(column))
        throw invalidContent('unknown_column', { column });
    if (!header.includes('sku') && !header.includes('product_external_reference'))
      throw invalidContent('missing_column', { column: 'sku' });
    if (!header.includes('price') && !header.includes('adjust_percent'))
      throw invalidContent('missing_column', { column: 'price' });
    const body = table.slice(1);
    if (body.length > MAX_IMPORT_ROWS)
      throw invalidContent('too_many_rows', { max: MAX_IMPORT_ROWS });
    const at = (row: string[], column: (typeof PRICE_LIST_CSV_COLUMNS)[number]) => {
      const index = header.indexOf(column);
      return index < 0 ? '' : (row[index] ?? '').trim();
    };

    const errors: RowProblem[] = [];
    const warnings: RowProblem[] = [];
    const failedRows = new Set<number>();
    const fail = (row: number, problem: Omit<RowProblem, 'row'>) => {
      failedRows.add(row);
      if (errors.length < MAX_REPORTED) errors.push({ row, ...problem });
    };

    // 1. Shape of each row; products by external reference (F07).
    const references = [
      ...new Set(body.map((row) => at(row, 'product_external_reference')).filter(Boolean)),
    ];
    const products = await deps.catalog.productsByExternalReference(references);
    type Parsed = { row: number; key: string; item: UpsertItem };
    const parsed: Parsed[] = [];
    const seen = new Map<string, number>();
    body.forEach((cells, index) => {
      const row = index + 2;
      const code = at(cells, 'price_list_code');
      if (code !== '' && code !== list.code) {
        fail(row, { code: 'INVALID', field: 'price_list_code', details: { reason: 'other_list' } });
        return;
      }
      const sku = at(cells, 'sku');
      const reference = at(cells, 'product_external_reference');
      if ((sku === '') === (reference === '')) {
        fail(row, { code: 'ENTRY_TARGET_REQUIRED', field: 'sku' });
        return;
      }
      const quantityText = at(cells, 'min_quantity');
      const minQuantity = quantityText === '' ? 1 : Number(quantityText);
      if (!Number.isInteger(minQuantity) || minQuantity < 1 || minQuantity > 1_000_000) {
        fail(row, { code: 'INVALID', field: 'min_quantity', details: { reason: 'out_of_range' } });
        return;
      }
      const price = at(cells, 'price');
      const percent = at(cells, 'adjust_percent');
      const compareAt = at(cells, 'compare_at');
      for (const [field, value, pattern] of [
        ['price', price, MONEY],
        ['adjust_percent', percent, PERCENT],
        ['compare_at', compareAt, MONEY],
      ] as const) {
        if (value !== '' && !pattern.test(value)) {
          fail(row, { code: 'INVALID', field, details: { reason: 'not_a_number' } });
          return;
        }
      }
      if (percent !== '' && (Number(percent) < -99.9999 || Number(percent) > 1000)) {
        fail(row, {
          code: 'INVALID',
          field: 'adjust_percent',
          details: { reason: 'out_of_range' },
        });
        return;
      }
      let item: UpsertItem;
      if (sku !== '') item = { sku };
      else {
        const product = products.get(reference);
        if (!product) {
          fail(row, { code: 'NOT_FOUND', field: 'product_external_reference' });
          return;
        }
        item = { product_id: encodePublicId('prd', product.product_id) };
      }
      item.min_quantity = minQuantity;
      item.price_amount = price === '' ? null : price;
      item.adjust_percent = percent === '' ? null : percent;
      item.compare_at_amount = compareAt === '' ? null : compareAt;
      const target = sku !== '' ? `s:${sku}` : `p:${reference}`;
      const key = `${target}:${String(minQuantity)}`;
      const first = seen.get(key);
      if (first !== undefined) {
        fail(row, { code: 'UNIQUE', field: 'sku', details: { duplicate_of_row: first } });
        return;
      }
      seen.set(key, row);
      parsed.push({ row, key: target, item });
    });

    // 2. The entry service in batches; one target's tiers stay in one batch (tier order checks).
    parsed.sort((a, b) =>
      a.key < b.key
        ? -1
        : a.key > b.key
          ? 1
          : (a.item.min_quantity ?? 1) - (b.item.min_quantity ?? 1),
    );
    let created = 0;
    let updated = 0;
    let unchanged = 0;
    const variantIds = new Set<string>();
    const productIds = new Set<string>();
    const kept: { t: string; q: number }[] = [];
    let state: PriceListRow = list;
    let start = 0;
    while (start < parsed.length) {
      let end = Math.min(start + BATCH, parsed.length);
      while (end < parsed.length && parsed[end]?.key === parsed[end - 1]?.key) end += 1;
      const batch = parsed.slice(start, end);
      const outcome = await service.upsert(
        context,
        state,
        batch.map((entry) => entry.item),
        { strict: input.strict ?? true, dryRun: dryRun || mode === 'replace', fieldPrefix: 'rows' },
      );
      outcome.results.forEach((result: UpsertResult, index) => {
        const row = (batch[index] as Parsed).row;
        if (result.error) {
          const { code, details } = result.error;
          fail(row, {
            code,
            ...(details === undefined ? {} : { details }),
            field: fieldOf(result.error.field),
          });
          return;
        }
        for (const warning of result.warnings)
          if (warnings.length < MAX_REPORTED)
            warnings.push({ row, code: warning.code, field: fieldOf(warning.field) });
        if (result.status === 'unchanged') unchanged += 1;
        const variant = result.variant_id ? decodePublicId('var', result.variant_id) : undefined;
        const product = result.product_id ? decodePublicId('prd', result.product_id) : undefined;
        const target = variant ?? product;
        if (target) kept.push({ t: target, q: result.min_quantity });
      });
      created += outcome.created;
      updated += outcome.updated;
      for (const id of outcome.variantIds) variantIds.add(id);
      for (const id of outcome.productIds) productIds.add(id);
      state = { ...state, entry_count: state.entry_count + outcome.created };
      start = end;
    }

    // 3. `replace`: all-or-nothing. The rows were validated above (dry); write them now, then
    // delete the entries the file does not name.
    let deleted = 0;
    const failed = failedRows.size;
    if (mode === 'replace' && failed === 0) {
      const keys = JSON.stringify(kept);
      const absent = sql`not exists (select 1 from jsonb_to_recordset(${keys}::jsonb) as k(t uuid, q int)
          where k.t = coalesce(${schema.priceListEntry.variant_id}, ${schema.priceListEntry.product_id})
            and k.q = ${schema.priceListEntry.min_quantity})`;
      if (dryRun) {
        const [counted] = await db
          .select({ n: sql<number>`count(*)::int` })
          .from(schema.priceListEntry)
          .where(sql`${schema.priceListEntry.price_list_id} = ${list.id} and ${absent}`);
        deleted = counted?.n ?? 0;
      } else {
        const removed = await service.deleteWhere(list, absent);
        deleted = removed.length;
        for (const row of removed) {
          if (row.variant_id) variantIds.add(row.variant_id);
          if (row.product_id) productIds.add(row.product_id);
        }
        const fresh = await findList(listPublicId(list.id), { lock: true });
        let rest = fresh;
        start = 0;
        while (start < parsed.length) {
          const batch = parsed.slice(start, start + BATCH);
          const outcome = await service.upsert(
            context,
            rest,
            batch.map((entry) => entry.item),
            { strict: input.strict ?? true, fieldPrefix: 'rows' },
          );
          rest = { ...rest, entry_count: rest.entry_count + outcome.created };
          start += BATCH;
        }
      }
    }
    if (mode === 'replace' && failed > 0 && !dryRun)
      throw priceListError('IMPORT_FAILED', 'content', {
        failed,
        errors: errors.slice(0, 100),
      });

    const wrote = !dryRun && created + updated + deleted > 0;
    if (wrote)
      await service.announce(
        context,
        list,
        {
          upserted: created + updated,
          deleted,
          variantIds: [...variantIds],
          productIds: [...productIds],
        },
        'price_list.import_entries',
      );
    return {
      rows: body.length,
      created,
      updated,
      unchanged,
      deleted,
      failed,
      dry_run: dryRun,
      errors,
      warnings,
    };
  };

  // ---- export ---------------------------------------------------------------------------------

  const exportEntries: OperationHandler<typeof priceListExportEntries> = async (input, context) => {
    environmentOf(context);
    const gate = channelGate(deps, context);
    const list = await findList(input.id);
    await gate.assertReadable(list);
    const rows = await db
      .select()
      .from(schema.priceListEntry)
      .where(sql`${schema.priceListEntry.price_list_id} = ${list.id}`);
    const variants = await deps.catalog.variants([
      ...new Set(rows.flatMap((row) => (row.variant_id ? [row.variant_id] : []))),
    ]);
    const products = await deps.catalog.products([
      ...new Set(rows.flatMap((row) => (row.product_id ? [row.product_id] : []))),
    ]);
    const decimals = await service.decimalsOf(list.currency);
    const money = (value: string | null) =>
      value === null ? null : formatDecimal(parseDecimal(value), decimals);
    const lines = rows
      .map((row) => {
        const variant = row.variant_id ? variants.get(row.variant_id) : undefined;
        const product = row.product_id ? products.get(row.product_id) : undefined;
        return {
          sort: `${variant?.product_name ?? product?.name ?? ''}\u0000${variant?.sku ?? ''}`,
          min: row.min_quantity,
          cells: [
            list.code,
            variant?.sku ?? null,
            product?.external_reference ?? null,
            row.min_quantity,
            money(row.price_amount),
            row.adjust_percent === null ? null : formatDecimal(parseDecimal(row.adjust_percent), 4),
            money(row.compare_at_amount),
          ],
        };
      })
      .sort((a, b) => (a.sort < b.sort ? -1 : a.sort > b.sort ? 1 : a.min - b.min));
    const content =
      csvLine(PRICE_LIST_CSV_COLUMNS) + lines.map((line) => csvLine(line.cells)).join('');
    return {
      filename: `${list.code}-entries.csv`,
      content_type: 'text/csv' as const,
      rows: lines.length,
      content,
    };
  };

  // ---- bulk adjust ----------------------------------------------------------------------------

  const bulkAdjust: OperationHandler<typeof priceListBulkAdjust> = async (input, context) => {
    const list = await lockWritable(deps, context, input.id);
    const dryRun = input.dry_run ?? true;
    const decode = (prefix: string, ids: readonly string[] | undefined, field: string) =>
      (ids ?? []).map((ref, index) => {
        const id = decodePublicId(prefix, ref);
        if (id === undefined)
          throw new ApiError({
            code: 'INVALID',
            field: `${field}.${String(index)}`,
            details: { reason: 'invalid_id' },
          });
        return id;
      });
    const variantIds = decode('var', input.variant_ids, 'variant_ids');
    const productIds = decode('prd', input.product_ids, 'product_ids');
    const filters: SQL[] = [];
    if (variantIds.length + productIds.length > 0) {
      const ofProducts = [...(await deps.catalog.variantsOfProducts(productIds)).values()].flat();
      const variants = [...variantIds, ...ofProducts];
      const any = (column: SQL, ids: string[]) =>
        ids.length === 0
          ? sql`false`
          : sql`${column} in (${sql.join(
              ids.map((id) => sql`${id}::uuid`),
              sql`, `,
            )})`;
      filters.push(sql`(${any(sql`variant_id`, variants)} or ${any(sql`product_id`, productIds)})`);
    }
    const scope = sql.join([sql`price_list_id = ${list.id}::uuid`, ...filters], sql` and `);
    const rows = await db
      .select()
      .from(schema.priceListEntry)
      .where(scope)
      .orderBy(schema.priceListEntry.id);
    const decimals = await service.decimalsOf(list.currency);
    const percent = parseDecimal(input.percent);
    const rounding = input.rounding ?? 'none';
    let skipped = 0;
    const changes: { id: string; price: string; row: (typeof rows)[number] }[] = [];
    for (const row of rows) {
      if (row.price_amount === null) {
        skipped += 1;
        continue;
      }
      const next = psychologicalRound(
        applyPercent(parseDecimal(row.price_amount), percent),
        rounding,
        decimals,
      );
      const price = formatDecimal(next, decimals);
      if (parseDecimal(price) === parseDecimal(row.price_amount)) continue;
      changes.push({ id: row.id, price, row });
    }
    if (!dryRun && changes.length > 0) {
      const values = JSON.stringify(changes.map((change) => ({ id: change.id, p: change.price })));
      await db.execute(sql`
        update price_list_entry e
        set price_amount = v.p,
            compare_at_amount = case when e.compare_at_amount < v.p then null else e.compare_at_amount end,
            updated_at = now(),
            updated_by_type = ${context.principal.actor.type},
            updated_by_id = ${context.principal.actor.id}
        from jsonb_to_recordset(${values}::jsonb) as v(id uuid, p numeric)
        where e.id = v.id`);
      await service.announce(
        context,
        list,
        {
          upserted: changes.length,
          deleted: 0,
          variantIds: [
            ...new Set(
              changes.flatMap((change) => (change.row.variant_id ? [change.row.variant_id] : [])),
            ),
          ],
          productIds: [
            ...new Set(
              changes.flatMap((change) => (change.row.product_id ? [change.row.product_id] : [])),
            ),
          ],
        },
        'price_list.bulk_adjust',
      );
      await audit(deps, context, {
        operation: 'price_list.bulk_adjust',
        action: 'update',
        resource: { type: 'price_list', id: list.id, display: list.name },
        before: null,
        after: { percent: input.percent, rounding, affected: changes.length },
      });
    }
    return {
      affected: changes.length,
      skipped,
      applied: !dryRun,
      items: changes.slice(0, 500).map((change) => ({
        variant_id: change.row.variant_id ? encodePublicId('var', change.row.variant_id) : null,
        product_id: change.row.product_id ? encodePublicId('prd', change.row.product_id) : null,
        min_quantity: change.row.min_quantity,
        price_amount: formatDecimal(parseDecimal(change.row.price_amount as string), decimals),
        new_price_amount: change.price,
      })),
    };
  };

  return { duplicate, importEntries, exportEntries, bulkAdjust };
}

/** `rows.12.price_amount` (entry service) → the CSV column `price`. */
function fieldOf(field: string | undefined): string {
  const leaf = field?.split('.').slice(2).join('.') ?? '';
  if (leaf === 'price_amount') return 'price';
  if (leaf === 'compare_at_amount') return 'compare_at';
  if (leaf === 'sku' || leaf === 'product_id' || leaf === '') return 'sku';
  return leaf;
}
