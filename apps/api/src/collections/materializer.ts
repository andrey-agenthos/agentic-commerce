import { randomUUID } from 'node:crypto';
import { db, runCrossEnv, runInScope, schema, sql } from '@commerce/db';
import { emit } from '../attributes/support.js';
import {
  col,
  emitProductsChanged,
  loadRules,
  recountCollection,
  type CollectionRow,
} from './store.js';
import { matchingProductIds } from './rule-sql.js';
import { timeDependence } from './rules.js';

// F08 §7.2, §8.8 materialization of smart collections: the full run with its status machine and
// atomic swap (F08.9), the incremental per-product runs from the replay queue and the nightly /
// hourly rebuilds (F08.10). Rule rows are `collection_product` rows with `source = 'rule'`.

export type Scope = { organizationId: string; environmentId: string };
const SYSTEM = { actor: { type: 'system', id: null } } as const;
/** F08 §7.2: a run that has been `running` longer than this is dead. */
export const RUN_TIMEOUT_MS = 10 * 60 * 1000;
/** Retry delays after a failed full run (§7.2): 1, 5 and 30 minutes, then manual. */
export const RETRY_DELAYS_MS = [60_000, 5 * 60_000, 30 * 60_000] as const;

const context = (requestId: string) => ({
  requestId,
  principal: SYSTEM,
});

type Diff = { added: string[]; removed: string[]; channelIds: Set<string> };
const NO_CHANNEL = '00000000-0000-0000-0000-000000000000';

async function channelsOf(collection: CollectionRow): Promise<(string | null)[]> {
  if (collection.evaluation_scope !== 'per_channel') return [null];
  const rows = await db
    .select({ id: schema.collectionChannelListing.channel_id })
    .from(schema.collectionChannelListing)
    .where(sql`${schema.collectionChannelListing.collection_id} = ${collection.id}`);
  return rows.map((row) => row.id);
}

export type RunResult = {
  status: 'idle' | 'pending' | 'failed' | 'skipped';
  added: number;
  removed: number;
};

export function collectionMaterializer(now: () => Date = () => new Date()) {
  /** Marks a smart collection `pending` (rules edited, listing added, nightly rebuild). */
  async function markPending(environmentId: string, collectionId: string) {
    await db.execute(sql`update collection set materialization_status = 'pending',
        materialization_attempts = 0, materialization_retry_at = null
      where environment_id = ${environmentId} and id = ${collectionId} and kind = 'smart'
        and materialization_status <> 'running'`);
  }

  /** §8.8.1: one full run. Returns what changed; a stale run (rules edited meanwhile) is discarded. */
  async function fullRun(scope: Scope, collectionId: string): Promise<RunResult> {
    const requestId = randomUUID();
    // Phase 1: claim the run (committed, so the dashboard sees `running`).
    const claimed = await runInScope({ kind: 'environment', ...scope }, async () => {
      const [row] = await db
        .select()
        .from(schema.collection)
        .where(sql`${schema.collection.id} = ${collectionId}`)
        .for('update');
      if (!row || row.kind !== 'smart') return null;
      const stale =
        row.materialization_status === 'running' &&
        row.materialization_started_at !== null &&
        now().getTime() - new Date(row.materialization_started_at).getTime() < RUN_TIMEOUT_MS;
      if (stale) return null;
      const startedAt = now();
      await db
        .update(schema.collection)
        .set({ materialization_status: 'running', materialization_started_at: startedAt })
        .where(sql`${schema.collection.id} = ${collectionId}`);
      return { row, startedAt };
    });
    if (!claimed) return { status: 'skipped', added: 0, removed: 0 };
    const { row, startedAt } = claimed;

    try {
      return await runInScope({ kind: 'environment', ...scope }, async () => {
        const rules = await loadRules(collectionId);
        const channels = await channelsOf(row);
        const fresh = new Map<string, Set<string>>();
        for (const channel of channels) {
          const ids = await matchingProductIds(
            scope.environmentId,
            rules,
            row.rule_match ?? 'all',
            channel,
            {
              now: startedAt,
            },
          );
          fresh.set(channel ?? NO_CHANNEL, new Set(ids));
        }
        // The swap: the row is locked, so nothing changes the rules between the check and the commit.
        const [locked] = await db
          .select()
          .from(schema.collection)
          .where(sql`${schema.collection.id} = ${collectionId}`)
          .for('update');
        if (!locked) return { status: 'skipped', added: 0, removed: 0 };
        if (locked.rules_version !== row.rules_version) {
          await db
            .update(schema.collection)
            .set({ materialization_status: 'pending' })
            .where(sql`${schema.collection.id} = ${collectionId}`);
          return { status: 'pending', added: 0, removed: 0 };
        }
        const diff = await swapRuleRows(scope.environmentId, collectionId, fresh);
        await db
          .update(schema.collection)
          .set({
            materialization_status: 'idle',
            materialized_rules_version: row.rules_version,
            materialized_at: now(),
            materialization_error: null,
            materialization_attempts: 0,
            materialization_retry_at: null,
            materialization_started_at: null,
          })
          .where(sql`${schema.collection.id} = ${collectionId}`);
        await recountCollection(scope.environmentId, collectionId);
        // The full run covered every change up to its start; later ones are replayed.
        await db.execute(sql`delete from collection_dirty_product
          where collection_id = ${collectionId} and occurred_at <= ${startedAt}`);
        await emitProductsChanged(context(requestId), row, {
          source: 'materialization',
          added: diff.added,
          removed: diff.removed,
          channelIds: [...diff.channelIds],
        });
        return {
          status: 'idle',
          added: diff.added.length,
          removed: diff.removed.length,
        };
      });
    } catch (error) {
      await failRun(scope, row, error, requestId);
      return { status: 'failed', added: 0, removed: 0 };
    }
  }

  async function failRun(scope: Scope, row: CollectionRow, error: unknown, requestId: string) {
    await runInScope({ kind: 'environment', ...scope }, async () => {
      const attempts = row.materialization_attempts + 1;
      const delay = RETRY_DELAYS_MS[attempts - 1];
      const message = error instanceof Error ? error.message : String(error);
      await db
        .update(schema.collection)
        .set({
          materialization_status: 'failed',
          materialization_error: {
            code: 'MATERIALIZATION_FAILED',
            message,
            at: now().toISOString(),
          },
          materialization_attempts: attempts,
          materialization_retry_at: delay === undefined ? null : new Date(now().getTime() + delay),
          materialization_started_at: null,
        })
        .where(sql`${schema.collection.id} = ${row.id}`);
      await emit(context(requestId), 'collection.materialization_failed', row.id, {
        collection_id: col(row.id),
        error: { code: 'MATERIALIZATION_FAILED', message },
        attempts,
      });
    });
  }

  /** Replaces the rule rows with `fresh` (per channel) and returns the diff (§8.8.3). */
  async function swapRuleRows(
    environmentId: string,
    collectionId: string,
    fresh: ReadonlyMap<string, ReadonlySet<string>>,
  ): Promise<Diff> {
    const existing = await db.execute<{ product_id: string; channel_id: string | null }>(sql`
      select product_id, channel_id from collection_product
      where environment_id = ${environmentId} and collection_id = ${collectionId} and source = 'rule'`);
    const have = new Map<string, Set<string>>();
    for (const row of existing.rows) {
      const key = row.channel_id ?? NO_CHANNEL;
      const set = have.get(key) ?? new Set<string>();
      set.add(row.product_id);
      have.set(key, set);
    }
    const diff: Diff = { added: [], removed: [], channelIds: new Set() };
    const addedSet = new Set<string>();
    const removedSet = new Set<string>();
    const keys = new Set([...fresh.keys(), ...have.keys()]);
    for (const key of keys) {
      const next = fresh.get(key) ?? new Set<string>();
      const prev = have.get(key) ?? new Set<string>();
      const added = [...next].filter((id) => !prev.has(id));
      const removed = [...prev].filter((id) => !next.has(id));
      const channel = key === NO_CHANNEL ? null : key;
      if (removed.length > 0) {
        for (let i = 0; i < removed.length; i += 5000) {
          await db.execute(sql`delete from collection_product
            where environment_id = ${environmentId} and collection_id = ${collectionId} and source = 'rule'
              and coalesce(channel_id, ${NO_CHANNEL}::uuid) = ${key}::uuid
              and product_id in (${sql.join(
                removed.slice(i, i + 5000).map((id) => sql`${id}::uuid`),
                sql`, `,
              )})`);
        }
      }
      for (let i = 0; i < added.length; i += 5000) {
        await db.insert(schema.collectionProduct).values(
          added.slice(i, i + 5000).map((productId) => ({
            environment_id: environmentId,
            collection_id: collectionId,
            product_id: productId,
            channel_id: channel,
            source: 'rule' as const,
            matched_at: now(),
          })),
        );
      }
      if (added.length > 0 || removed.length > 0) {
        if (channel !== null) diff.channelIds.add(channel);
      }
      for (const id of added) addedSet.add(id);
      for (const id of removed) removedSet.add(id);
    }
    // A product that moved between channels is neither added nor removed overall.
    diff.added = [...addedSet].filter((id) => !removedSet.has(id) && !stillMember(have, fresh, id));
    diff.removed = [...removedSet].filter(
      (id) => !addedSet.has(id) && !stillMember(have, fresh, id),
    );
    await db.execute(sql`update collection_product set matched_at = ${now()}
      where environment_id = ${environmentId} and collection_id = ${collectionId} and source = 'rule'`);
    return diff;
  }

  /** A product that keeps a rule row in some channel did not change overall. */
  function stillMember(
    have: ReadonlyMap<string, ReadonlySet<string>>,
    fresh: ReadonlyMap<string, ReadonlySet<string>>,
    id: string,
  ): boolean {
    const before = [...have.values()].some((set) => set.has(id));
    const after = [...fresh.values()].some((set) => set.has(id));
    return before && after;
  }

  /** §8.8.2: re-evaluates `productIds` for an idle collection; returns what changed. */
  async function incrementalRun(
    scope: Scope,
    collectionId: string,
    productIds: readonly string[],
    requestId: string,
  ): Promise<{ added: number; removed: number }> {
    return runInScope({ kind: 'environment', ...scope }, async () => {
      const [row] = await db
        .select()
        .from(schema.collection)
        .where(sql`${schema.collection.id} = ${collectionId}`)
        .for('update');
      if (!row || row.kind !== 'smart') return { added: 0, removed: 0 };
      if (row.materialization_status === 'pending' || row.materialization_status === 'running') {
        return { added: 0, removed: 0 };
      }
      const rules = await loadRules(collectionId);
      const channels = await channelsOf(row);
      const added = new Set<string>();
      const removed = new Set<string>();
      const touched = new Set<string>();
      for (const productId of productIds) {
        let before = false;
        let after = false;
        for (const channel of channels) {
          const matches =
            (
              await matchingProductIds(
                scope.environmentId,
                rules,
                row.rule_match ?? 'all',
                channel,
                {
                  productId,
                  now: now(),
                },
              )
            ).length > 0;
          const has = await db.execute(sql`select 1 from collection_product
            where environment_id = ${scope.environmentId} and collection_id = ${collectionId}
              and product_id = ${productId} and source = 'rule'
              and coalesce(channel_id, ${NO_CHANNEL}::uuid) = ${channel ?? NO_CHANNEL}::uuid limit 1`);
          const had = has.rows.length > 0;
          if (had) before = true;
          if (matches) after = true;
          if (matches && !had) {
            await db.insert(schema.collectionProduct).values({
              environment_id: scope.environmentId,
              collection_id: collectionId,
              product_id: productId,
              channel_id: channel,
              source: 'rule',
              matched_at: now(),
            });
            if (channel) touched.add(channel);
          } else if (!matches && had) {
            await db.execute(sql`delete from collection_product
              where environment_id = ${scope.environmentId} and collection_id = ${collectionId}
                and product_id = ${productId} and source = 'rule'
                and coalesce(channel_id, ${NO_CHANNEL}::uuid) = ${channel ?? NO_CHANNEL}::uuid`);
            if (channel) touched.add(channel);
          } else if (matches) {
            await db.execute(sql`update collection_product set matched_at = ${now()}
              where environment_id = ${scope.environmentId} and collection_id = ${collectionId}
                and product_id = ${productId} and source = 'rule'
                and coalesce(channel_id, ${NO_CHANNEL}::uuid) = ${channel ?? NO_CHANNEL}::uuid`);
          }
        }
        if (after && !before) added.add(productId);
        if (before && !after) removed.add(productId);
      }
      if (added.size > 0 || removed.size > 0) {
        await recountCollection(scope.environmentId, collectionId);
        await emitProductsChanged(context(requestId), row, {
          source: 'incremental',
          added: [...added],
          removed: [...removed],
          channelIds: [...touched],
        });
      }
      return { added: added.size, removed: removed.size };
    });
  }

  type Work = {
    organization_id: string;
    environment_id: string;
    collection_id: string;
    status?: string;
  };

  /** Environments and collections that have something to do now. */
  async function dueWork(options: { nightly: boolean; hourly: boolean }): Promise<{
    full: Work[];
    dirty: Work[];
  }> {
    return runCrossEnv('collection_materialization_due', async () => {
      const at = now();
      const full = await db.execute<Work & { rules: unknown }>(sql`
        select e.organization_id, c.environment_id, c.id as collection_id, c.materialization_status as status
        from collection c join environment e on e.id = c.environment_id
        where c.kind = 'smart' and (
          c.materialization_status = 'pending'
          or (c.materialization_status = 'failed' and c.materialization_retry_at is not null and c.materialization_retry_at <= ${at})
          or (c.materialization_status = 'running' and c.materialization_started_at <= ${new Date(at.getTime() - RUN_TIMEOUT_MS)})
          ${options.nightly ? sql`or (c.materialization_status = 'idle' and (c.materialized_at is null or c.materialized_at <= ${new Date(at.getTime() - 20 * 3_600_000)}))` : sql``}
        )`);
      const dirty = await db.execute<Work>(sql`
        select distinct e.organization_id, d.environment_id, d.collection_id
        from collection_dirty_product d join environment e on e.id = d.environment_id
        join collection c on c.id = d.collection_id
        where c.materialization_status in ('idle', 'failed')`);
      return { full: full.rows, dirty: dirty.rows };
    });
  }

  /** Smart collections with a time window of at most 7 days are rebuilt every hour (§8.8.4). */
  async function markHourly(): Promise<number> {
    return runCrossEnv('collection_materialization_hourly', async () => {
      const rows = await db.execute<{
        id: string;
        environment_id: string;
        operator: string;
        value: Record<string, unknown> | null;
      }>(sql`
        select c.id, c.environment_id, r.operator, r.value from collection c
        join collection_rule r on r.collection_id = c.id
        where c.kind = 'smart' and c.materialization_status = 'idle'
          and r.operator in ('within_last_days', 'within_next_days', 'older_than_days')`);
      const ids = new Set<string>();
      for (const row of rows.rows) if (timeDependence([row]).shortWindow) ids.add(row.id);
      if (ids.size === 0) return 0;
      await db.execute(sql`update collection set materialization_status = 'pending'
        where id in (${sql.join(
          [...ids].map((id) => sql`${id}::uuid`),
          sql`, `,
        )})`);
      return ids.size;
    });
  }

  return {
    markPending,
    fullRun,
    incrementalRun,

    /**
     * One tick of the job: full runs that are due, then the replay queue. `nightly` also rebuilds
     * every smart collection that was not computed for 20 hours and reports the rows an incremental
     * run had missed (`driftRows`, AC-F08-36); `hourly` rebuilds the short-window collections.
     */
    async tick(options: { nightly?: boolean; hourly?: boolean } = {}) {
      if (options.hourly) await markHourly();
      const work = await dueWork({
        nightly: options.nightly === true,
        hourly: options.hourly === true,
      });
      let runs = 0;
      let driftRows = 0;
      for (const item of work.full) {
        const scope = { organizationId: item.organization_id, environmentId: item.environment_id };
        const result = await fullRun(scope, item.collection_id);
        if (result.status === 'idle') {
          runs += 1;
          // A rebuild of an idle collection that finds changes means incremental runs missed some.
          if (options.nightly && item.status === 'idle') {
            const rules = await runInScope({ kind: 'environment', ...scope }, () =>
              loadRules(item.collection_id),
            );
            if (!timeDependence(rules).timeDependent) driftRows += result.added + result.removed;
          }
        }
      }
      let replayed = 0;
      for (const item of work.dirty) {
        const scope = { organizationId: item.organization_id, environmentId: item.environment_id };
        const requestId = randomUUID();
        const taken = await runInScope({ kind: 'environment', ...scope }, async () => {
          const rows = await db.execute<{ product_id: string; occurred_at: string }>(sql`
            select product_id, occurred_at::text as occurred_at from collection_dirty_product
            where collection_id = ${item.collection_id} order by occurred_at limit 1000`);
          return rows.rows;
        });
        if (taken.length === 0) continue;
        await incrementalRun(
          scope,
          item.collection_id,
          taken.map((row) => row.product_id),
          requestId,
        );
        await runInScope({ kind: 'environment', ...scope }, async () => {
          for (const row of taken) {
            await db.execute(sql`delete from collection_dirty_product
              where collection_id = ${item.collection_id} and product_id = ${row.product_id}
                and occurred_at <= ${row.occurred_at}::timestamptz`);
          }
        });
        replayed += taken.length;
      }
      return { runs, replayed, driftRows };
    },
  };
}

export type CollectionMaterializer = ReturnType<typeof collectionMaterializer>;
