// F12 §9.6 (slice F12.10): the Admin operations of channel price rules, runs and locks.
import {
  ApiError,
  decodePublicId,
  encodePublicId,
  priceListError,
  type channelPriceLockList,
  type channelPriceLockRemove,
  type channelPriceLockSet,
  type channelPriceRuleActivate,
  type channelPriceRuleCreate,
  type channelPriceRuleDeactivate,
  type channelPriceRuleDelete,
  type channelPriceRuleGet,
  type channelPriceRuleList,
  type channelPriceRulePause,
  type channelPriceRulePreview,
  type channelPriceRuleResume,
  type channelPriceRuleRun,
  type channelPriceRuleRunDiff,
  type channelPriceRuleRunGet,
  type channelPriceRuleRunList,
  type channelPriceRuleUpdate,
} from '@commerce/contracts';
import { db, schema, sql } from '@commerce/db';
import { diffFields, emit, environmentOf, writeAudit } from '../attributes/support.js';
import type { OperationContext, OperationHandler } from '../gateway/handlers.js';
import { guarded } from './list.handlers.js';
import type { PriceListDependencies } from './ports.js';
import {
  assertNoCycle,
  assertTargetFree,
  channelInfo,
  decodeChannel,
  executeRun,
  findRule,
  formatRate10,
  planBatch,
  presentLocks,
  presentRule,
  presentRun,
  ruleMath,
  ruleRate,
  rulePublicId,
  type RuleRow,
} from './rules.js';
import { money } from './rules-engine.js';
import { scopeToStorage } from './support.js';

type Opt<T> = T | undefined;
type Fields = {
  name?: Opt<string>;
  rate_source?: Opt<'fixed' | 'exchange_rate'>;
  fixed_rate?: Opt<string | null>;
  rate_adjust_percent?: Opt<string>;
  markup_percent?: Opt<string>;
  rounding?: Opt<RuleRow['rounding']>;
  custom_ending?: Opt<string | null>;
  rounding_min_price?: Opt<string>;
  apply_to_compare_at?: Opt<boolean>;
  convert_cost?: Opt<boolean>;
  min_margin_percent?: Opt<string | null>;
  margin_policy?: Opt<RuleRow['margin_policy']>;
  scope?: Opt<Parameters<typeof scopeToStorage>[0]>;
  create_missing_listings?: Opt<boolean>;
  publish_created_listings?: Opt<boolean>;
  mode?: Opt<'auto_sync' | 'one_time'>;
  sync_on?: Opt<string[]>;
  lock_on_manual_edit?: Opt<boolean>;
  max_rate_change_guard_percent?: Opt<string>;
};

const SCALARS = [
  'name',
  'rate_source',
  'fixed_rate',
  'rate_adjust_percent',
  'markup_percent',
  'rounding',
  'custom_ending',
  'rounding_min_price',
  'apply_to_compare_at',
  'convert_cost',
  'min_margin_percent',
  'margin_policy',
  'create_missing_listings',
  'publish_created_listings',
  'mode',
  'lock_on_manual_edit',
  'max_rate_change_guard_percent',
] as const;

/** The column values of the given fields, checked against each other (§5.10). */
function columns(input: Fields, current: Partial<RuleRow>): Partial<RuleRow> {
  const out: Record<string, unknown> = {};
  for (const key of SCALARS) if (input[key] !== undefined) out[key] = input[key];
  if (input.scope !== undefined) out['scope'] = scopeToStorage(input.scope, 'scope');
  if (input.sync_on !== undefined) out['sync_on'] = [...new Set(input.sync_on)];
  const merged = { ...current, ...out } as Partial<RuleRow>;
  if (merged.rounding !== 'custom_ending') out['custom_ending'] = null;
  else if (merged.custom_ending === null || merged.custom_ending === undefined) {
    throw new ApiError({
      code: 'INVALID',
      field: 'custom_ending',
      details: { reason: 'required' },
    });
  }
  if (merged.rate_source === 'fixed' && !merged.fixed_rate) {
    throw new ApiError({ code: 'INVALID', field: 'fixed_rate', details: { reason: 'required' } });
  }
  return out;
}

const actor = (context: OperationContext) => ({
  type: context.principal.actor.type,
  id: context.principal.actor.id,
});

export function channelPriceRuleHandlers(deps: PriceListDependencies) {
  async function announce(
    context: OperationContext,
    type: 'created' | 'updated',
    row: RuleRow,
    before?: RuleRow,
  ) {
    const rule = await presentRule(deps, row);
    await emit(
      context,
      `channel_price_rule.${type}`,
      row.id,
      { rule },
      before ? diffFields(before, row, [...SCALARS, 'status', 'paused_reason']) : undefined,
    );
    await writeAudit(deps.audit, context, {
      operation: `channel_price_rule.${type === 'created' ? 'create' : 'update'}`,
      action: type === 'created' ? 'create' : 'update',
      resource: { type: 'channel_price_rule', id: row.id, display: row.name },
      before: before ?? null,
      after: row,
    });
    return rule;
  }

  async function setStatus(
    context: OperationContext,
    row: RuleRow,
    status: RuleRow['status'],
    pausedReason: string | null,
  ): Promise<RuleRow> {
    const [updated] = (await db
      .update(schema.channelPriceRule)
      .set({
        status,
        paused_reason: pausedReason,
        version: sql`${schema.channelPriceRule.version} + 1`,
        updated_by_type: context.principal.actor.type,
        updated_by_id: context.principal.actor.id,
      })
      .where(sql`${schema.channelPriceRule.id} = ${row.id}`)
      .returning()) as [RuleRow];
    await announce(context, 'updated', updated, row);
    return updated;
  }

  const list: OperationHandler<typeof channelPriceRuleList> = async (input) => {
    const where = [sql`true`];
    if (input.status?.length)
      where.push(
        sql`status in (${sql.join(
          input.status.map((s) => sql`${s}`),
          sql`, `,
        )})`,
      );
    if (input.source_channel_id)
      where.push(
        sql`source_channel_id = ${decodeChannel(input.source_channel_id, 'source_channel_id')}::uuid`,
      );
    if (input.target_channel_id)
      where.push(
        sql`target_channel_id = ${decodeChannel(input.target_channel_id, 'target_channel_id')}::uuid`,
      );
    const rows = await db
      .select()
      .from(schema.channelPriceRule)
      .where(sql.join(where, sql` and `))
      .orderBy(schema.channelPriceRule.name, schema.channelPriceRule.id);
    const items = [];
    for (const row of rows) items.push(await presentRule(deps, row));
    return { items };
  };

  const get: OperationHandler<typeof channelPriceRuleGet> = async (input) =>
    presentRule(deps, await findRule(input.id));

  const create: OperationHandler<typeof channelPriceRuleCreate> = async (input, context) => {
    const environment = environmentOf(context);
    const sourceId = decodeChannel(input.source_channel_id, 'source_channel_id');
    const targetId = decodeChannel(input.target_channel_id, 'target_channel_id');
    if (sourceId === targetId) {
      throw new ApiError({
        code: 'INVALID',
        field: 'target_channel_id',
        details: { reason: 'same_channel' },
      });
    }
    await channelInfo(sourceId, 'source_channel_id');
    await channelInfo(targetId, 'target_channel_id');
    await assertNoCycle(null, sourceId, targetId);
    const values = columns(input, { rounding: 'up_to_99', rate_source: 'exchange_rate' });
    const sourceCode = (await channelCode(sourceId)) ?? 'source';
    const targetCode = (await channelCode(targetId)) ?? 'target';
    const row = await guarded(async () => {
      const [made] = await db
        .insert(schema.channelPriceRule)
        .values({
          ...values,
          environment_id: environment.id,
          name: input.name ?? `${sourceCode} → ${targetCode}`,
          source_channel_id: sourceId,
          target_channel_id: targetId,
          created_by_type: context.principal.actor.type as RuleRow['created_by_type'],
          created_by_id: context.principal.actor.id,
          updated_by_type: context.principal.actor.type as RuleRow['updated_by_type'],
          updated_by_id: context.principal.actor.id,
        })
        .returning();
      return made as RuleRow;
    });
    return announce(context, 'created', row);
  };

  async function channelCode(id: string): Promise<string | null> {
    const rows = await db.execute<{ code: string | null }>(
      sql`select code from channel where id = ${id}::uuid`,
    );
    return rows.rows[0]?.code ?? null;
  }

  const update: OperationHandler<typeof channelPriceRuleUpdate> = async (input, context) => {
    const row = await findRule(input.id, true);
    if (input.expected_version !== undefined && input.expected_version !== row.version) {
      throw new ApiError({
        code: 'CONFLICT',
        field: 'expected_version',
        details: { current_version: row.version },
      });
    }
    const sourceId = input.source_channel_id
      ? decodeChannel(input.source_channel_id, 'source_channel_id')
      : row.source_channel_id;
    const targetId = input.target_channel_id
      ? decodeChannel(input.target_channel_id, 'target_channel_id')
      : row.target_channel_id;
    if (sourceId !== row.source_channel_id || targetId !== row.target_channel_id) {
      if (row.status !== 'draft')
        throw priceListError('PRICE_RULE_CHANNELS_FIXED', 'target_channel_id');
      if (sourceId === targetId) {
        throw new ApiError({
          code: 'INVALID',
          field: 'target_channel_id',
          details: { reason: 'same_channel' },
        });
      }
      await channelInfo(sourceId, 'source_channel_id');
      await channelInfo(targetId, 'target_channel_id');
      await assertNoCycle(row.id, sourceId, targetId);
    }
    const values = columns(input, row);
    const updated = await guarded(async () => {
      const [made] = await db
        .update(schema.channelPriceRule)
        .set({
          ...values,
          source_channel_id: sourceId,
          target_channel_id: targetId,
          version: sql`${schema.channelPriceRule.version} + 1`,
          updated_by_type: context.principal.actor.type,
          updated_by_id: context.principal.actor.id,
        })
        .where(sql`${schema.channelPriceRule.id} = ${row.id}`)
        .returning();
      return made as RuleRow;
    });
    return announce(context, 'updated', updated, row);
  };

  const activate: OperationHandler<typeof channelPriceRuleActivate> = async (input, context) => {
    let row = await findRule(input.id, true);
    if (row.status !== 'draft') {
      throw new ApiError({
        code: 'STATE_TRANSITION',
        field: 'id',
        details: { from: row.status, to: 'active' },
      });
    }
    await assertTargetFree(row);
    await assertNoCycle(row.id, row.source_channel_id, row.target_channel_id);
    row = await setStatus(context, row, 'active', null);
    if (!input.run_now) return { rule: await presentRule(deps, row), run: null };
    const done = await executeRun(deps, context, row.id, {
      trigger: 'rule_activated',
      dryRun: false,
    });
    return { rule: await presentRule(deps, done.rule), run: presentRun(done.run) };
  };

  const deactivate: OperationHandler<typeof channelPriceRuleDeactivate> = async (
    input,
    context,
  ) => {
    const row = await findRule(input.id, true);
    if (row.status === 'draft') return presentRule(deps, row);
    return presentRule(deps, await setStatus(context, row, 'draft', null));
  };

  const pause: OperationHandler<typeof channelPriceRulePause> = async (input, context) => {
    const row = await findRule(input.id, true);
    if (row.status === 'paused') return presentRule(deps, row);
    if (row.status !== 'active') {
      throw new ApiError({
        code: 'STATE_TRANSITION',
        field: 'id',
        details: { from: row.status, to: 'paused' },
      });
    }
    return presentRule(deps, await setStatus(context, row, 'paused', 'manual'));
  };

  const resume: OperationHandler<typeof channelPriceRuleResume> = async (input, context) => {
    let row = await findRule(input.id, true);
    if (row.status !== 'paused') {
      throw new ApiError({
        code: 'STATE_TRANSITION',
        field: 'id',
        details: { from: row.status, to: 'active' },
      });
    }
    const guard = row.paused_reason === 'RATE_GUARD';
    if (guard && input.confirm_rate !== true) {
      throw priceListError('RATE_CONFIRMATION_REQUIRED', 'confirm_rate', {
        last_rate: row.last_rate,
      });
    }
    await assertTargetFree(row);
    row = await setStatus(context, row, 'active', null);
    if (!guard) return { rule: await presentRule(deps, row), run: null };
    const done = await executeRun(deps, context, row.id, { trigger: 'manual', dryRun: false });
    return { rule: await presentRule(deps, done.rule), run: presentRun(done.run) };
  };

  const remove: OperationHandler<typeof channelPriceRuleDelete> = async (input, context) => {
    const row = await findRule(input.id, true);
    if (row.status === 'active') throw priceListError('PRICE_RULE_ACTIVE', 'id');
    let locks = 0;
    if (input.delete_locks) {
      const gone = await db.execute(
        sql`delete from channel_price_lock where channel_id = ${row.target_channel_id}::uuid returning variant_id`,
      );
      locks = gone.rows.length;
    }
    await db.delete(schema.channelPriceRule).where(sql`${schema.channelPriceRule.id} = ${row.id}`);
    await emit(context, 'channel_price_rule.deleted', row.id, {
      id: rulePublicId(row.id),
      name: row.name,
      locks_deleted: locks,
    });
    await writeAudit(deps.audit, context, {
      operation: 'channel_price_rule.delete',
      action: 'delete',
      resource: { type: 'channel_price_rule', id: row.id, display: row.name },
      before: row,
      context: { locks_deleted: locks },
    });
    return { ok: true as const };
  };

  const run: OperationHandler<typeof channelPriceRuleRun> = async (input, context) => {
    const row = await findRule(input.id);
    const variantIds = input.variant_ids?.map((ref, index) => {
      const id = decodePublicId('var', ref);
      if (id === undefined)
        throw new ApiError({ code: 'INVALID', field: `variant_ids.${String(index)}` });
      return id;
    });
    const done = await executeRun(deps, context, row.id, {
      trigger: 'manual',
      dryRun: input.dry_run,
      variantIds,
    });
    return presentRun(done.run);
  };

  const preview: OperationHandler<typeof channelPriceRulePreview> = async (input) => {
    const base: Partial<RuleRow> = input.id
      ? await findRule(input.id)
      : {
          rate_source: 'exchange_rate',
          rate_adjust_percent: '0',
          markup_percent: '0',
          rounding: 'up_to_99',
          custom_ending: null,
          rounding_min_price: '0',
          apply_to_compare_at: true,
          convert_cost: true,
          min_margin_percent: null,
          margin_policy: 'raise_to_min_margin',
          scope: { all: true },
          create_missing_listings: false,
          fixed_rate: null,
        };
    const sourceRef =
      input.source_channel_id ??
      (base.source_channel_id && encodePublicId('chn', base.source_channel_id));
    const targetRef =
      input.target_channel_id ??
      (base.target_channel_id && encodePublicId('chn', base.target_channel_id));
    if (!sourceRef)
      throw new ApiError({
        code: 'INVALID',
        field: 'source_channel_id',
        details: { reason: 'required' },
      });
    if (!targetRef)
      throw new ApiError({
        code: 'INVALID',
        field: 'target_channel_id',
        details: { reason: 'required' },
      });
    const rule = { ...base, ...columns(input, base) } as RuleRow;
    const source = await channelInfo(
      decodeChannel(sourceRef, 'source_channel_id'),
      'source_channel_id',
    );
    const target = await channelInfo(
      decodeChannel(targetRef, 'target_channel_id'),
      'target_channel_id',
    );
    const rate = await ruleRate(deps, rule, source, target, deps.now());
    if (!rate) throw priceListError('PRICE_RULE_RATE_NOT_FOUND', 'rate_source');
    const candidates = input.variant_ids
      ? input.variant_ids.flatMap((ref) => decodePublicId('var', ref) ?? [])
      : (await deps.catalog.pricedVariants(source.id)).slice(0, 2000);
    const planned = await planBatch(
      deps,
      rule,
      ruleMath(rule, rate.rate, target.decimals),
      source,
      target,
      candidates,
    );
    const d = target.decimals;
    return {
      rate: formatRate10(rate.rate),
      items: planned.slice(0, input.sample_size).map((item) => ({
        variant_id: encodePublicId('var', item.variant_id),
        sku: item.sku,
        product_name: item.product_name,
        source_price: item.source_price,
        rate: formatRate10(rate.rate),
        raw: item.plan.raw === null ? null : money(item.plan.raw, 4),
        rounded: money(item.plan.rounded, d),
        cost: money(item.plan.cost, d),
        margin_percent: item.plan.margin === null ? null : money(item.plan.margin, 2),
        result: money(item.plan.price, d),
        current_price: item.current?.price ?? null,
        compare_at: money(item.plan.compareAt, d),
        flags: item.plan.flags,
      })),
    };
  };

  const runList: OperationHandler<typeof channelPriceRuleRunList> = async (input) => {
    const rule = await findRule(input.rule_id);
    const rows = await db
      .select()
      .from(schema.channelPriceRuleRun)
      .where(sql`${schema.channelPriceRuleRun.channel_price_rule_id} = ${rule.id}`)
      .orderBy(sql`created_at desc, id desc`)
      .limit(input.first);
    return { items: rows.map(presentRun) };
  };

  async function findRun(ref: string) {
    const id = decodePublicId('cpx', ref);
    const row =
      id === undefined
        ? undefined
        : (
            await db
              .select()
              .from(schema.channelPriceRuleRun)
              .where(sql`${schema.channelPriceRuleRun.id} = ${id}`)
              .limit(1)
          )[0];
    if (!row)
      throw new ApiError({
        code: 'NOT_FOUND',
        field: 'id',
        details: { resource: 'channel_price_rule_run' },
      });
    return row;
  }

  const runGet: OperationHandler<typeof channelPriceRuleRunGet> = async (input) =>
    presentRun(await findRun(input.id));

  const runDiff: OperationHandler<typeof channelPriceRuleRunDiff> = async (input) => {
    const row = await findRun(input.id);
    if (row.diff_csv === null)
      throw new ApiError({ code: 'NOT_FOUND', field: 'id', details: { resource: 'diff' } });
    return {
      filename: `${encodePublicId('cpx', row.id)}.csv`,
      content_type: 'text/csv' as const,
      content: row.diff_csv,
    };
  };

  const lockList: OperationHandler<typeof channelPriceLockList> = async (input) => {
    const channelId = decodeChannel(input.channel_id, 'channel_id');
    const where = [sql`channel_id = ${channelId}::uuid`];
    if (input.variant_id) {
      const id = decodePublicId('var', input.variant_id);
      if (id === undefined) return { items: [] };
      where.push(sql`variant_id = ${id}::uuid`);
    }
    if (input.reason) where.push(sql`reason = ${input.reason}`);
    if (input.search) {
      const found = await deps.catalog.search(input.search, 500);
      if (found.variant_ids.length === 0) return { items: [] };
      where.push(
        sql`variant_id in (${sql.join(
          found.variant_ids.map((id) => sql`${id}::uuid`),
          sql`, `,
        )})`,
      );
    }
    const rows = await db
      .select()
      .from(schema.channelPriceLock)
      .where(sql.join(where, sql` and `))
      .orderBy(sql`locked_at desc, variant_id`)
      .limit(input.first);
    return { items: await presentLocks(deps, rows) };
  };

  function variantIdsOf(refs: readonly string[]): string[] {
    return refs.map((ref, index) => {
      const id = decodePublicId('var', ref);
      if (id === undefined)
        throw new ApiError({ code: 'INVALID', field: `variant_ids.${String(index)}` });
      return id;
    });
  }

  const lockSet: OperationHandler<typeof channelPriceLockSet> = async (input, context) => {
    const channel = await channelInfo(decodeChannel(input.channel_id, 'channel_id'), 'channel_id');
    const ids = [...new Set(variantIdsOf(input.variant_ids))];
    const locked = await setLocks(deps, context, channel.id, ids, input.reason, input.note ?? null);
    return { locked: locked.length, unchanged: ids.length - locked.length };
  };

  const lockRemove: OperationHandler<typeof channelPriceLockRemove> = async (input, context) => {
    const channel = await channelInfo(decodeChannel(input.channel_id, 'channel_id'), 'channel_id');
    const ids = [...new Set(variantIdsOf(input.variant_ids))];
    const gone = await db.execute<{ variant_id: string }>(sql`
      delete from channel_price_lock where channel_id = ${channel.id}::uuid
        and variant_id in (${sql.join(
          ids.map((id) => sql`${id}::uuid`),
          sql`, `,
        )}) returning variant_id`);
    const removed = gone.rows.map((row) => row.variant_id);
    if (removed.length > 0) {
      await emit(context, 'channel_price_lock.changed', channel.id, {
        channel_id: encodePublicId('chn', channel.id),
        variant_ids: removed.map((id) => encodePublicId('var', id)),
        action: 'unlocked',
        reason: null,
      });
      await writeAudit(deps.audit, context, {
        operation: 'channel_price_lock.remove',
        action: 'delete',
        resource: { type: 'channel', id: channel.id },
        context: { variant_ids: removed.map((id) => encodePublicId('var', id)) },
      });
    }
    return { removed: removed.length };
  };

  return {
    list,
    get,
    create,
    update,
    activate,
    deactivate,
    pause,
    resume,
    remove,
    run,
    preview,
    runList,
    runGet,
    runDiff,
    lockList,
    lockSet,
    lockRemove,
  };
}

/** Locks variants of a channel (new ones only), with the event and the audit entry. */
export async function setLocks(
  deps: PriceListDependencies,
  context: OperationContext,
  channelId: string,
  variantIds: readonly string[],
  reason: 'manual_edit' | 'explicit' | 'import',
  note: string | null,
): Promise<string[]> {
  const known = [...(await deps.catalog.variants(variantIds)).keys()];
  if (known.length === 0) return [];
  const who = actor(context);
  const made = await db.execute<{ variant_id: string }>(sql`
    insert into channel_price_lock (channel_id, variant_id, reason, note, locked_by_type, locked_by_id)
    select ${channelId}::uuid, id, ${reason}, ${note}, ${who.type}, ${who.id}::uuid
    from unnest(array[${sql.join(
      known.map((id) => sql`${id}::uuid`),
      sql`, `,
    )}]) as id
    on conflict do nothing
    returning variant_id`);
  const locked = made.rows.map((row) => row.variant_id);
  if (locked.length > 0) {
    await emit(context, 'channel_price_lock.changed', channelId, {
      channel_id: encodePublicId('chn', channelId),
      variant_ids: locked.map((id) => encodePublicId('var', id)),
      action: 'locked',
      reason,
    });
    await writeAudit(deps.audit, context, {
      operation: 'channel_price_lock.set',
      action: 'create',
      resource: { type: 'channel', id: channelId },
      context: { reason, variant_ids: locked.map((id) => encodePublicId('var', id)) },
    });
  }
  return locked;
}
