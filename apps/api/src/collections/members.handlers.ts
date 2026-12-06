import {
  ApiError,
  categoryError,
  decodePublicId,
  MAX_COLLECTION_PINS,
  MAX_MANUAL_COLLECTION_PRODUCTS,
  type collectionAddProducts,
  type collectionExcludeProducts,
  type collectionIncludeProducts,
  type collectionPinProducts,
  type collectionPreviewRules,
  type collectionProducts,
  type collectionRematerialize,
  type collectionRemoveProducts,
  type collectionReorderProducts,
  type collectionUnpinProducts,
} from '@commerce/contracts';
import { db, schema, sql, eq } from '@commerce/db';
import { emit, environmentOf, invalid, notFound, writeAudit } from '../attributes/support.js';
import type { OperationContext, OperationHandler } from '../gateway/handlers.js';
import { channelGuard } from '../products/list-sql.js';
import { listMembers } from './members.js';
import type { CollectionDependencies } from './ports.js';
import { countMatching } from './rule-sql.js';
import { normalizeRules } from './rules.js';
import {
  applyManualOrder,
  chn,
  col,
  emitProductsChanged,
  findCollection,
  manualOrder,
  pinOrder,
  prd,
  recountCollection,
  snapshotOf,
  writePins,
  type CollectionRow,
} from './store.js';

// F08 §9.3 products of a collection: manual membership (F08.8), pins and exclusions of smart
// collections (F08.9), rule preview and rematerialization.

export function memberHandlers(deps: CollectionDependencies) {
  function productIds(refs: readonly string[], field: string): string[] {
    const out: string[] = [];
    for (const [index, ref] of refs.entries()) {
      const id = decodePublicId('prd', ref);
      if (id === undefined) throw notFound(`${field}[${String(index)}]`);
      if (!out.includes(id)) out.push(id);
    }
    return out;
  }

  async function existing(ids: readonly string[], field: string): Promise<void> {
    const facts = await deps.products.find(ids);
    for (const [index, id] of ids.entries())
      if (!facts.has(id)) throw notFound(`${field}[${String(index)}]`);
  }

  const requireKind = (row: CollectionRow, kind: 'manual' | 'smart', field = 'id') => {
    if (row.kind !== kind) throw categoryError('COLLECTION_KIND_MISMATCH', field);
  };

  /** Bumps the version, recounts and reports a membership change (event, audit, F07 reports). */
  async function settle(
    context: OperationContext,
    row: CollectionRow,
    operation: string,
    change: { added: readonly string[]; removed: readonly string[] },
    reportProducts = false,
  ): Promise<void> {
    const environment = environmentOf(context);
    await recountCollection(environment.id, row.id);
    await db
      .update(schema.collection)
      .set({
        version: sql`${schema.collection.version} + 1`,
        updated_by_type: context.principal.actor.type,
        updated_by_id: context.principal.actor.id,
      })
      .where(eq(schema.collection.id, row.id));
    await writeAudit(deps.audit, context, {
      operation,
      action: 'update',
      resource: { type: 'collection', id: row.id, display: row.name },
      context: { added: change.added.length, removed: change.removed.length },
    });
    await emitProductsChanged(context, row, { source: 'manual', ...change });
    if (reportProducts) {
      for (const id of change.added)
        await deps.products.reportCollections(id, { from: [], to: [row.id] }, context);
      for (const id of change.removed)
        await deps.products.reportCollections(id, { from: [row.id], to: [] }, context);
    }
  }

  async function pinsOf(environmentId: string, collectionId: string) {
    return (await pinOrder(environmentId, collectionId)).map((id, index) => ({
      product_id: prd(id),
      position: index + 1,
    }));
  }

  return {
    products: (async (input, context) => {
      const environment = environmentOf(context);
      const collection = await findCollection(environment.id, input.id, { field: 'id' });
      const guard = channelGuard(deps.channels, context);
      const channel = input.channel
        ? await guard.resolve(environment.id, input.channel, 'channel')
        : undefined;
      if (collection.evaluation_scope === 'per_channel' && !channel) {
        throw new ApiError({ code: 'REQUIRED', field: 'channel' });
      }
      const strategy = input.sort_strategy ?? 'default';
      const first = input.first;
      const cursorQuery = {
        op: 'collection.products',
        filter: { id: collection.id, excluded: input.include_excluded === true },
        search: input.search,
        channel: channel?.id,
        sort: [{ field: strategy, direction: 'asc' as const, nulls: 'last' as const }],
      };
      const offset = input.after
        ? Number(context.cursors.verify(input.after, cursorQuery)[0] ?? 0)
        : 0;
      const rows = await listMembers({
        environmentId: environment.id,
        collection,
        channelId: channel?.id ?? null,
        includeExcluded: input.include_excluded === true,
        strategy,
        search: input.search,
        storefront: false,
        limit: first + 1,
        offset,
      });
      const items = rows.slice(0, first).map((row) => ({
        id: prd(row.id),
        name: row.name,
        slug: row.slug,
        status: row.status,
        source: row.source,
        is_pinned: row.is_pinned,
        is_excluded: row.is_excluded,
        position: row.position,
        visible_in_channel: row.visible,
      }));
      const sign = (position: number) => context.cursors.sign(cursorQuery, [position]);
      return {
        items,
        page_info: {
          has_next_page: rows.length > first,
          has_previous_page: offset > 0,
          start_cursor: items.length > 0 ? sign(offset) : null,
          end_cursor: items.length > 0 ? sign(offset + items.length) : null,
        },
      };
    }) satisfies OperationHandler<typeof collectionProducts>,

    addProducts: (async (input, context) => {
      const environment = environmentOf(context);
      const row = await findCollection(environment.id, input.id, { lock: true, field: 'id' });
      requireKind(row, 'manual');
      const ids = productIds(input.product_ids, 'product_ids');
      await existing(ids, 'product_ids');
      const order = await manualOrder(environment.id, row.id);
      const present = new Set(order);
      const added = ids.filter((id) => !present.has(id));
      const skipped = ids.filter((id) => present.has(id));
      if (order.length + added.length > MAX_MANUAL_COLLECTION_PRODUCTS) {
        throw new ApiError({
          code: 'PLAN_LIMIT_EXCEEDED',
          details: {
            limit: MAX_MANUAL_COLLECTION_PRODUCTS,
            reason: 'products_per_manual_collection',
          },
        });
      }
      if (added.length > 0) {
        const at = Math.min(Math.max((input.position ?? order.length + 1) - 1, 0), order.length);
        order.splice(at, 0, ...added);
        await applyManualOrder(environment.id, row.id, order, context.principal.actor);
        await settle(context, row, 'collection.add_products', { added, removed: [] }, true);
      }
      return { added: added.map(prd), skipped: skipped.map(prd) };
    }) satisfies OperationHandler<typeof collectionAddProducts>,

    removeProducts: (async (input, context) => {
      const environment = environmentOf(context);
      const row = await findCollection(environment.id, input.id, { lock: true, field: 'id' });
      requireKind(row, 'manual');
      const ids = productIds(input.product_ids, 'product_ids');
      const order = await manualOrder(environment.id, row.id);
      const removed = ids.filter((id) => order.includes(id));
      if (removed.length > 0) {
        await applyManualOrder(
          environment.id,
          row.id,
          order.filter((id) => !removed.includes(id)),
          context.principal.actor,
        );
        await settle(context, row, 'collection.remove_products', { added: [], removed }, true);
      }
      return { removed: removed.map(prd) };
    }) satisfies OperationHandler<typeof collectionRemoveProducts>,

    reorderProducts: (async (input, context) => {
      const environment = environmentOf(context);
      const row = await findCollection(environment.id, input.id, { lock: true, field: 'id' });
      requireKind(row, 'manual');
      if (row.sort_strategy !== 'manual') throw invalid('sort_strategy', 'manual_sort_required');
      if ((input.moves === undefined) === (input.ordered_ids === undefined)) {
        throw invalid('moves', 'moves_or_ordered_ids');
      }
      const before = await manualOrder(environment.id, row.id);
      let next: string[];
      if (input.ordered_ids !== undefined) {
        next = productIds(input.ordered_ids, 'ordered_ids');
        if (next.length !== before.length || next.some((id) => !before.includes(id))) {
          throw invalid('ordered_ids', 'must_list_every_member');
        }
      } else {
        next = [...before];
        for (const [index, move] of (input.moves ?? []).entries()) {
          const [id] = productIds([move.product_id], `moves[${String(index)}].product_id`);
          const from = next.indexOf(id as string);
          if (from === -1)
            throw categoryError('PRODUCT_NOT_IN_CATEGORY', `moves[${String(index)}].product_id`);
          next.splice(from, 1);
          next.splice(Math.min(move.position - 1, next.length), 0, id as string);
        }
      }
      const updated = next.reduce((n, id, index) => (before[index] === id ? n : n + 1), 0);
      if (updated > 0) {
        await applyManualOrder(environment.id, row.id, next, context.principal.actor);
        await db
          .update(schema.collection)
          .set({ version: sql`${schema.collection.version} + 1` })
          .where(eq(schema.collection.id, row.id));
        await writeAudit(deps.audit, context, {
          operation: 'collection.reorder_products',
          action: 'update',
          resource: { type: 'collection', id: row.id, display: row.name },
          context: { updated },
        });
        await emit(
          context,
          'collection.updated',
          row.id,
          await snapshotOf(await findCollection(environment.id, col(row.id))),
          {
            product_order: [null, 'changed'],
          },
        );
      }
      return { updated };
    }) satisfies OperationHandler<typeof collectionReorderProducts>,

    pinProducts: (async (input, context) => {
      const environment = environmentOf(context);
      const row = await findCollection(environment.id, input.id, { lock: true, field: 'id' });
      requireKind(row, 'smart');
      const items = input.items.map((item, index) => ({
        id: productIds([item.product_id], `items[${String(index)}].product_id`)[0] as string,
        position: item.position,
      }));
      await existing(
        items.map((item) => item.id),
        'items',
      );
      if (input.allow_non_matching !== true) {
        const matching = await db.execute<{ product_id: string }>(sql`
          select distinct product_id from collection_product
          where collection_id = ${row.id} and source = 'rule' and not is_excluded
            and product_id in (${sql.join(
              items.map((item) => sql`${item.id}::uuid`),
              sql`, `,
            )})`);
        const ok = new Set(matching.rows.map((r) => r.product_id));
        for (const [index, item] of items.entries()) {
          if (!ok.has(item.id)) throw invalid(`items[${String(index)}].product_id`, 'not_matching');
        }
      }
      const order = await pinOrder(environment.id, row.id);
      const before = new Set(order);
      for (const item of items) {
        const from = order.indexOf(item.id);
        if (from !== -1) order.splice(from, 1);
        order.splice(Math.min(item.position - 1, order.length), 0, item.id);
      }
      if (order.length > MAX_COLLECTION_PINS)
        throw categoryError('TOO_MANY_PINS', 'items', { limit: MAX_COLLECTION_PINS });
      // A pin replaces an exclusion of the same product.
      await db.execute(sql`delete from collection_product where collection_id = ${row.id} and is_excluded
        and product_id in (${sql.join(
          items.map((item) => sql`${item.id}::uuid`),
          sql`, `,
        )})`);
      await writePins(environment.id, row.id, order, context.principal.actor);
      await settle(context, row, 'collection.pin_products', {
        added: items.map((i) => i.id).filter((id) => !before.has(id)),
        removed: [],
      });
      return { pins: await pinsOf(environment.id, row.id) };
    }) satisfies OperationHandler<typeof collectionPinProducts>,

    unpinProducts: (async (input, context) => {
      const environment = environmentOf(context);
      const row = await findCollection(environment.id, input.id, { lock: true, field: 'id' });
      requireKind(row, 'smart');
      const ids = productIds(input.product_ids, 'product_ids');
      const order = await pinOrder(environment.id, row.id);
      const removed = ids.filter((id) => order.includes(id));
      if (removed.length > 0) {
        await writePins(
          environment.id,
          row.id,
          order.filter((id) => !removed.includes(id)),
          context.principal.actor,
        );
        // A pinned non-matching member leaves with its pin.
        const stillMatching = await db.execute<{ product_id: string }>(sql`
          select distinct product_id from collection_product where collection_id = ${row.id} and source = 'rule'
            and product_id in (${sql.join(
              removed.map((id) => sql`${id}::uuid`),
              sql`, `,
            )})`);
        const keeps = new Set(stillMatching.rows.map((r) => r.product_id));
        await settle(context, row, 'collection.unpin_products', {
          added: [],
          removed: removed.filter((id) => !keeps.has(id)),
        });
      }
      return { pins: await pinsOf(environment.id, row.id) };
    }) satisfies OperationHandler<typeof collectionUnpinProducts>,

    excludeProducts: (async (input, context) => {
      const environment = environmentOf(context);
      const row = await findCollection(environment.id, input.id, { lock: true, field: 'id' });
      requireKind(row, 'smart');
      const ids = productIds(input.product_ids, 'product_ids');
      await existing(ids, 'product_ids');
      const pins = await pinOrder(environment.id, row.id);
      const idList = sql.join(
        ids.map((id) => sql`${id}::uuid`),
        sql`, `,
      );
      const wasMember = await db.execute<{ product_id: string }>(sql`
        select product_id from collection_product where collection_id = ${row.id}
        group by product_id having not bool_or(is_excluded) and product_id in (${idList})`);
      await db.execute(
        sql`delete from collection_product where collection_id = ${row.id} and is_pinned and product_id in (${idList})`,
      );
      if (ids.some((id) => pins.includes(id))) {
        const remaining = pins.filter((id) => !ids.includes(id));
        await writePins(environment.id, row.id, remaining, context.principal.actor);
      }
      await db
        .insert(schema.collectionProduct)
        .values(
          ids.map((id) => ({
            environment_id: environment.id,
            collection_id: row.id,
            product_id: id,
            channel_id: null,
            source: 'manual' as const,
            is_excluded: true,
            added_by_type: context.principal.actor.type as 'user',
            added_by_id: context.principal.actor.id,
          })),
        )
        .onConflictDoNothing();
      await settle(context, row, 'collection.exclude_products', {
        added: [],
        removed: wasMember.rows.map((r) => r.product_id),
      });
      return { updated: ids.map(prd) };
    }) satisfies OperationHandler<typeof collectionExcludeProducts>,

    includeProducts: (async (input, context) => {
      const environment = environmentOf(context);
      const row = await findCollection(environment.id, input.id, { lock: true, field: 'id' });
      requireKind(row, 'smart');
      const ids = productIds(input.product_ids, 'product_ids');
      const idList = sql.join(
        ids.map((id) => sql`${id}::uuid`),
        sql`, `,
      );
      const lifted = await db.execute<{ product_id: string }>(sql`
        delete from collection_product where collection_id = ${row.id} and is_excluded and product_id in (${idList})
        returning product_id`);
      const nowMatching = await db.execute<{ product_id: string }>(sql`
        select distinct product_id from collection_product where collection_id = ${row.id} and source = 'rule' and product_id in (${idList})`);
      const matching = new Set(nowMatching.rows.map((r) => r.product_id));
      await settle(context, row, 'collection.include_products', {
        added: lifted.rows.map((r) => r.product_id).filter((id) => matching.has(id)),
        removed: [],
      });
      return { updated: lifted.rows.map((r) => prd(r.product_id)) };
    }) satisfies OperationHandler<typeof collectionIncludeProducts>,

    previewRules: (async (input, context) => {
      const environment = environmentOf(context);
      const guard = channelGuard(deps.channels, context);
      const rules = await normalizeRules(input.rules, {
        environmentId: environment.id,
        scope: input.evaluation_scope,
      });
      const channels = [];
      for (const [index, ref] of (input.channel_ids ?? []).entries()) {
        channels.push(await guard.resolve(environment.id, ref, `channel_ids[${String(index)}]`));
      }
      const size = input.sample_size ?? 10;
      const counts: { channel_id: string | null; total: number; visible: number | null }[] = [];
      let sample: { id: string; name: string; slug: string }[] = [];
      if (input.evaluation_scope === 'per_channel') {
        if (channels.length === 0) throw new ApiError({ code: 'REQUIRED', field: 'channel_ids' });
        for (const [index, channel] of channels.entries()) {
          const result = await countMatching(
            environment.id,
            rules,
            input.rule_match,
            channel.id,
            channel.id,
            index === 0 ? size : 0,
          );
          counts.push({
            channel_id: chn(channel.id),
            total: result.total,
            visible: result.visible,
          });
          if (index === 0) sample = result.sample;
        }
      } else {
        const total = await countMatching(
          environment.id,
          rules,
          input.rule_match,
          null,
          null,
          size,
        );
        counts.push({ channel_id: null, total: total.total, visible: null });
        sample = total.sample;
        for (const channel of channels) {
          const result = await countMatching(
            environment.id,
            rules,
            input.rule_match,
            null,
            channel.id,
            0,
          );
          counts.push({
            channel_id: chn(channel.id),
            total: result.total,
            visible: result.visible,
          });
        }
      }
      if (input.collection_id !== undefined) {
        const collection = await findCollection(environment.id, input.collection_id, {
          field: 'collection_id',
        });
        const pins = await pinOrder(environment.id, collection.id);
        const excluded = await db.execute<{ n: string }>(
          sql`select count(distinct product_id)::text as n from collection_product where collection_id = ${collection.id} and is_excluded`,
        );
        counts[0] = {
          ...(counts[0] as (typeof counts)[number]),
          total: (counts[0]?.total ?? 0) + pins.length - Number(excluded.rows[0]?.n ?? 0),
        };
      }
      return { counts, sample: sample.map((s) => ({ ...s, id: prd(s.id) })), approximate: false };
    }) satisfies OperationHandler<typeof collectionPreviewRules>,

    rematerialize: (async (input, context) => {
      const environment = environmentOf(context);
      const row = await findCollection(environment.id, input.id, { lock: true, field: 'id' });
      requireKind(row, 'smart');
      if (row.materialization_status === 'running')
        throw categoryError('MATERIALIZATION_IN_PROGRESS', 'id');
      await db
        .update(schema.collection)
        .set({
          materialization_status: 'pending',
          materialization_attempts: 0,
          materialization_retry_at: null,
        })
        .where(eq(schema.collection.id, row.id));
      await writeAudit(deps.audit, context, {
        operation: 'collection.rematerialize',
        action: 'update',
        resource: { type: 'collection', id: row.id, display: row.name },
      });
      return { status: 'pending' as const };
    }) satisfies OperationHandler<typeof collectionRematerialize>,
  };
}

export type MemberHandlers = ReturnType<typeof memberHandlers>;
