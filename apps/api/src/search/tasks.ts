import { decodePublicId, encodePublicId } from '@commerce/contracts';
import { db, newId, schema, sql } from '@commerce/db';
import { emit } from '../attributes/support.js';
import { lockAlias, searchIndexService, systemContext, type SearchIndexPorts } from './indexes.js';
import { hasBoostTagRules } from './merchandising.js';
import { buildDocuments } from './projection.js';

// F22 §8.11 incremental indexing (slice F22.4). Domain events become rows of `search_index_task`
// (the worker's search consumer); this processor claims the due ones, coalesces them per product,
// re-reads the products from the database (last write wins on current state, never the event
// payload) and writes them to every version of the affected aliases that is live or being built
// (dual write). Fan-out tasks expand to the member products; scheduled publications become tasks
// due at their time (AC-F22-01).

type TaskRow = schema.SearchIndexTaskRow;
export type TaskEntity = schema.SearchTaskEntity;
export type TaskOperation = schema.SearchTaskOperation;

export type TaskInput = {
  entity_type: TaskEntity;
  entity_id: string;
  /** NULL = every channel. */
  channel_id?: string | null;
  operation: TaskOperation;
  not_before?: Date;
  priority?: number;
  source_event_id?: string | null;
};

export const CLAIM_LIMIT = 200;
export const LEASE_SECONDS = 60;
export const MAX_ATTEMPTS = 10;
const MAX_BACKOFF_SECONDS = 15 * 60;
export const FAN_OUT_PAGE = 1000;
const FAN_OUT_PRIORITY = 6;
const VISIBILITY_PRIORITY = 1;
const DRIFT_PRIORITY = 7;
const BOOST_TAGS_PRIORITY = 8;
/** Writes go to the versions that serve or will serve: live and every build in progress. */
const TARGET_STATUSES = ['live', 'building', 'catching_up', 'validating'] as const;
const ZERO_UUID = '00000000-0000-0000-0000-000000000000';
const FAN_OUT_ENTITIES = new Set<TaskEntity>([
  'category',
  'collection',
  'brand',
  'tag',
  'attribute',
]);

/** Default priorities of §5.1.7: visibility, price and stock changes first, popularity last. */
export function defaultPriority(operation: TaskOperation): number {
  if (operation === 'partial_price' || operation === 'partial_stock') return VISIBILITY_PRIORITY;
  if (operation === 'partial_popularity') return 9;
  if (operation === 'fan_out') return FAN_OUT_PRIORITY;
  return 5;
}

const keyOf = (task: TaskInput) =>
  [task.entity_type, task.entity_id, task.channel_id ?? '', task.operation].join(':');

/**
 * Enqueues tasks of the storefront index; a task already pending for the same entity, channel and
 * operation is coalesced (`not_before` and `priority` take the earlier and the higher; a task
 * parked after its retries were exhausted becomes due again). Returns the number of rows written.
 */
export async function enqueueSearchTasks(
  environmentId: string,
  tasks: readonly TaskInput[],
  now: Date = new Date(),
): Promise<number> {
  const unique = new Map<string, TaskInput>();
  for (const task of tasks) {
    const key = keyOf(task);
    const known = unique.get(key);
    const notBefore = task.not_before ?? now;
    const priority = task.priority ?? defaultPriority(task.operation);
    unique.set(
      key,
      known
        ? {
            ...known,
            not_before: new Date(
              Math.min((known.not_before ?? now).getTime(), notBefore.getTime()),
            ),
            priority: Math.min(known.priority ?? priority, priority),
          }
        : { ...task, not_before: notBefore, priority },
    );
  }
  if (unique.size === 0) return 0;
  const values = [...unique.values()].map(
    (task) => sql`(${newId()}, ${environmentId}, 'storefront_products', ${task.entity_type},
      ${task.entity_id}::uuid, ${task.channel_id ?? null}::uuid, ${task.operation},
      ${task.not_before ?? now}, ${task.priority ?? 5}, ${now}, ${task.source_event_id ?? null}::uuid)`,
  );
  const written = await db.execute(sql`
    insert into search_index_task (id, environment_id, index_kind, entity_type, entity_id,
      channel_id, operation, not_before, priority, enqueued_at, source_event_id)
    values ${sql.join(values, sql`, `)}
    on conflict (environment_id, index_kind, entity_type, entity_id,
      coalesce(channel_id, ${sql.raw(`'${ZERO_UUID}'`)}::uuid), operation)
      where locked_until is null
    do update set
      not_before = least(search_index_task.not_before, excluded.not_before),
      priority = least(search_index_task.priority, excluded.priority),
      attempts = case when search_index_task.not_before = 'infinity'
        then 0 else search_index_task.attempts end,
      last_error = case when search_index_task.not_before = 'infinity'
        then null else search_index_task.last_error end`);
  return written.rowCount ?? unique.size;
}

type Target = {
  channelId: string;
  locale: string;
  aliases: Map<string, string[]>;
  /** A version of the alias is still being bulk loaded (it needs the replay records). */
  loading: boolean;
};

export function searchTaskService(ports: SearchIndexPorts) {
  const indexes = searchIndexService(ports);

  async function claim(now: Date): Promise<TaskRow[]> {
    const lease = new Date(now.getTime() + LEASE_SECONDS * 1000);
    const claimed = await db.execute<TaskRow>(sql`
      update search_index_task set locked_until = ${lease}
      where id in (
        select id from search_index_task
        where index_kind = 'storefront_products' and not_before <= ${now}
          and (locked_until is null or locked_until < ${now})
        order by priority, enqueued_at
        limit ${CLAIM_LIMIT}
        for update skip locked)
      returning *`);
    return claimed.rows;
  }

  /** The versions to write, per channel and locale (live plus builds in progress). */
  async function targets(channelIds: ReadonlySet<string> | 'all'): Promise<Target[]> {
    const rows = await db.execute<{
      channel_id: string;
      locale: string;
      alias: string;
      physical_name: string;
      status: string;
    }>(sql`
      select channel_id, locale, alias, physical_name, status from search_index
      where kind = 'storefront_products' and channel_id is not null
        and status = any(${sql.param([...TARGET_STATUSES])}::text[])
        ${channelIds === 'all' ? sql`` : sql`and channel_id = any(${sql.param([...channelIds])}::uuid[])`}
      order by channel_id, locale, index_version`);
    const byKey = new Map<string, Target>();
    for (const row of rows.rows) {
      const key = `${row.channel_id}:${row.locale}`;
      const target = byKey.get(key) ?? {
        channelId: row.channel_id,
        locale: row.locale,
        aliases: new Map<string, string[]>(),
        loading: false,
      };
      if (row.status === 'building' || row.status === 'catching_up') target.loading = true;
      target.aliases.set(row.alias, [...(target.aliases.get(row.alias) ?? []), row.physical_name]);
      byKey.set(key, target);
    }
    return [...byKey.values()];
  }

  /** Re-projects products into the targets; returns the ids whose documents failed. */
  async function write(
    environmentId: string,
    products: Map<string, Set<string> | 'all'>,
    now: Date,
  ): Promise<{ failed: Map<string, string>; follow: TaskInput[] }> {
    const failed = new Map<string, string>();
    const follow: TaskInput[] = [];
    const replay = new Map<string, Set<string>>();
    if (products.size === 0) return { failed, follow };
    const everywhere = [...products.values()].some((channels) => channels === 'all');
    const channelIds = new Set<string>();
    for (const channels of products.values()) {
      if (channels !== 'all') for (const id of channels) channelIds.add(id);
    }
    for (const target of await targets(everywhere ? 'all' : channelIds)) {
      const ids = [...products.entries()]
        .filter(([, channels]) => channels === 'all' || channels.has(target.channelId))
        .map(([id]) => id);
      if (ids.length === 0) continue;
      for (const alias of target.aliases.keys()) await lockAlias(alias);
      const { upserts, deletes } = await buildDocuments(
        ports,
        target.channelId,
        target.locale,
        ids,
        now,
      );
      const names = [...target.aliases.values()].flat();
      const result = await ports
        .engine()
        .bulk(names, [
          ...upserts.map((entry) => ({ op: 'upsert' as const, id: entry.id, doc: entry.doc })),
          ...deletes.map((id) => ({ op: 'delete' as const, id })),
        ]);
      for (const entry of result.failed) failed.set(entry.id, entry.error);
      if (target.loading) {
        const known = replay.get(target.channelId) ?? new Set<string>();
        for (const id of ids) known.add(id);
        replay.set(target.channelId, known);
      }
      // AC-F22-01: a publication or an end of listing ahead becomes a task due at that time.
      const transitions = await ports.catalog.transitions(target.channelId, ids, now);
      for (const [id, at] of transitions) {
        follow.push({
          entity_type: 'product',
          entity_id: id,
          channel_id: target.channelId,
          operation: 'upsert',
          not_before: at,
          priority: VISIBILITY_PRIORITY,
        });
      }
    }
    await recordReplay(environmentId, replay, now);
    return { failed, follow };
  }

  /**
   * §7.1 catching_up: what was written while a bulk load ran is recorded (a parked row that is
   * never claimed, `locked_until = infinity`) so the build projects it again after the load.
   */
  async function recordReplay(environmentId: string, replay: Map<string, Set<string>>, now: Date) {
    const values = [...replay.entries()].flatMap(([channelId, ids]) =>
      [...ids].map(
        (id) => sql`(${newId()}, ${environmentId}, 'storefront_products', 'product', ${id}::uuid,
          ${channelId}::uuid, 'upsert', 'infinity'::timestamptz, 9, ${now}, 'infinity'::timestamptz)`,
      ),
    );
    if (values.length === 0) return;
    await db.execute(sql`
      insert into search_index_task (id, environment_id, index_kind, entity_type, entity_id,
        channel_id, operation, not_before, priority, enqueued_at, locked_until)
      values ${sql.join(values, sql`, `)}`);
  }

  /** Channel tasks: a new channel or locale gets its index, a removed one loses its aliases. */
  async function channels(tasks: readonly TaskRow[], environmentId: string) {
    if (tasks.some((task) => task.operation === 'upsert')) await indexes.ensure(environmentId);
    const removed = tasks.filter((task) => task.operation === 'delete');
    if (removed.length === 0) return;
    const enabled = new Map(
      (await ports.channelLocales()).map((channel) => [channel.id, new Set(channel.locales)]),
    );
    const stale = await indexes.rows(sql`
      kind = 'storefront_products' and status not in ('deleted')
      and channel_id = any(${sql.param(removed.map((task) => task.entity_id))}::uuid[])`);
    for (const row of stale) {
      if (row.channel_id && enabled.get(row.channel_id)?.has(row.locale)) continue;
      try {
        await ports.engine().deleteIndex(row.physical_name);
      } catch {
        // Already gone.
      }
      await db
        .update(schema.searchIndex)
        .set({
          status: 'deleted',
          version: sql`${schema.searchIndex.version} + 1`,
          updated_at: ports.now(),
        })
        .where(sql`${schema.searchIndex.id} = ${row.id}`);
    }
  }

  /** Fan-out: the member products of a category, collection, brand, tag or attribute. */
  async function fanOut(task: TaskRow, now: Date): Promise<number> {
    let after: string | null = null;
    let count = 0;
    for (;;) {
      const members = await ports.membership.members(
        task.entity_type as 'category' | 'collection' | 'brand' | 'tag' | 'attribute',
        task.entity_id,
        after,
        FAN_OUT_PAGE,
      );
      if (members.length === 0) return count;
      count += await enqueueSearchTasks(
        task.environment_id,
        members.map((id) => ({
          entity_type: 'product',
          entity_id: id,
          channel_id: task.channel_id,
          operation: 'upsert',
          priority: FAN_OUT_PRIORITY,
          source_event_id: task.source_event_id,
        })),
        now,
      );
      if (members.length < FAN_OUT_PAGE) return count;
      after = members.at(-1) ?? null;
    }
  }

  /** Failed tasks back off (2^attempts s, at most 15 min); after 10 attempts they are parked. */
  async function retry(tasks: readonly TaskRow[], error: string, now: Date) {
    if (tasks.length === 0) return [];
    const ids = tasks.map((task) => task.id);
    // A newer pending twin takes over: the claimed row goes, the twin retries the same work.
    await db.execute(sql`
      delete from search_index_task t
      where t.id = any(${sql.param(ids)}::uuid[]) and exists (
        select 1 from search_index_task u
        where u.locked_until is null and u.id <> t.id and u.environment_id = t.environment_id
          and u.index_kind = t.index_kind and u.entity_type = t.entity_type
          and u.entity_id = t.entity_id and u.operation = t.operation
          and coalesce(u.channel_id, ${sql.raw(`'${ZERO_UUID}'`)}::uuid)
            = coalesce(t.channel_id, ${sql.raw(`'${ZERO_UUID}'`)}::uuid))`);
    const parked = await db.execute<TaskRow>(sql`
      update search_index_task set
        attempts = attempts + 1,
        locked_until = null,
        last_error = ${error.slice(0, 1000)},
        not_before = case when attempts + 1 >= ${MAX_ATTEMPTS} then 'infinity'::timestamptz
          else ${now}::timestamptz + make_interval(secs => least(power(2, attempts + 1), ${MAX_BACKOFF_SECONDS}))
          end
      where id = any(${sql.param(ids)}::uuid[])
      returning *`);
    return parked.rows.filter((row) => row.attempts >= MAX_ATTEMPTS);
  }

  /** §11: exhausted retries mark the affected aliases degraded. */
  async function degraded(parked: readonly TaskRow[], now: Date) {
    if (parked.length === 0) return;
    const channelIds = parked.some((task) => task.channel_id === null)
      ? 'all'
      : new Set(parked.flatMap((task) => (task.channel_id ? [task.channel_id] : [])));
    const lag = await db.execute<{ pending: number; oldest: Date | string | null }>(sql`
      select count(*)::int as pending, min(enqueued_at) as oldest from search_index_task
      where index_kind = 'storefront_products'`);
    const oldest = lag.rows[0]?.oldest ? new Date(lag.rows[0].oldest).getTime() : now.getTime();
    for (const target of await targets(channelIds)) {
      for (const alias of target.aliases.keys()) {
        const live = await indexes.rows(sql`alias = ${alias} and status = 'live'`);
        const subject = live[0]?.id ?? null;
        if (!subject) continue;
        await emit(systemContext(), 'search.index.degraded', subject, {
          alias,
          pending_tasks: lag.rows[0]?.pending ?? 0,
          oldest_task_age_s: Math.max(0, Math.round((now.getTime() - oldest) / 1000)),
          engine_health: (await ports.engine().health()).status,
        });
      }
    }
  }

  /** One claimed batch: returns how many tasks it handled. */
  async function batch(environmentId: string): Promise<number> {
    const now = ports.now();
    const claimed = await claim(now);
    if (claimed.length === 0) return 0;
    const done: string[] = [];
    const channelTasks = claimed.filter((task) => task.entity_type === 'channel');
    if (channelTasks.length > 0) {
      await channels(channelTasks, environmentId);
      done.push(...channelTasks.map((task) => task.id));
    }
    for (const task of claimed.filter((row) => FAN_OUT_ENTITIES.has(row.entity_type))) {
      await fanOut(task, now);
      done.push(task.id);
    }
    // Product tasks, directly or through their variants; every operation re-reads the product.
    const productTasks = claimed.filter(
      (task) => task.entity_type === 'product' || task.entity_type === 'variant',
    );
    const variantIds = productTasks
      .filter((task) => task.entity_type === 'variant')
      .map((task) => task.entity_id);
    const parents =
      variantIds.length > 0
        ? await ports.catalog.productsOf(variantIds)
        : new Map<string, string>();
    const products = new Map<string, Set<string> | 'all'>();
    const tasksOf = new Map<string, TaskRow[]>();
    for (const task of productTasks) {
      const productId: string | undefined =
        task.entity_type === 'product' ? task.entity_id : parents.get(task.entity_id);
      if (!productId) {
        done.push(task.id);
        continue;
      }
      const known = products.get(productId);
      if (known !== 'all') {
        if (task.channel_id === null) products.set(productId, 'all');
        else products.set(productId, new Set([...(known ?? []), task.channel_id]));
      }
      tasksOf.set(productId, [...(tasksOf.get(productId) ?? []), task]);
    }
    let failedTasks: TaskRow[] = [];
    let error = '';
    try {
      const { failed, follow } = await write(environmentId, products, now);
      for (const [productId, tasks] of tasksOf) {
        const reason = failed.get(encodePublicId('prd', productId));
        if (reason === undefined) done.push(...tasks.map((task) => task.id));
        else {
          failedTasks.push(...tasks);
          error = reason;
        }
      }
      if (done.length > 0) {
        await db.execute(sql`
          delete from search_index_task where id = any(${sql.param(done)}::uuid[])`);
      }
      await enqueueSearchTasks(environmentId, follow, now);
    } catch (cause) {
      failedTasks = [...tasksOf.values()].flat();
      error = cause instanceof Error ? cause.message : String(cause);
      if (done.length > 0) {
        await db.execute(sql`
          delete from search_index_task where id = any(${sql.param(done)}::uuid[])`);
      }
    }
    await degraded(await retry(failedTasks, error, now), now);
    return claimed.length;
  }

  /** Drains the due tasks of the environment until `deadline` (ms since epoch). */
  async function process(environmentId: string, deadline: number): Promise<number> {
    let handled = 0;
    while (Date.now() < deadline) {
      const count = await db.transaction(() => batch(environmentId));
      handled += count;
      if (count < CLAIM_LIMIT) return handled;
    }
    return handled;
  }

  /**
   * §8.9 drift check: a sample of the eligible products (`ratio`, 1 % weekly) is projected again
   * and compared with the live documents; differences and missing documents become upserts.
   */
  async function drift(environmentId: string, ratio: number): Promise<number> {
    const now = ports.now();
    const live = await indexes.rows(
      sql`kind = 'storefront_products' and status = 'live' and channel_id is not null`,
    );
    const tasks: TaskInput[] = [];
    for (const row of live) {
      if (!row.channel_id) continue;
      const sample = await ports.catalog.sample(row.channel_id, ratio, now);
      if (sample.length === 0) continue;
      const { upserts } = await buildDocuments(ports, row.channel_id, row.locale, sample, now);
      for (const entry of upserts) {
        const stored = await ports.engine().getDocument(row.alias, entry.id);
        if (stored !== null && stableJson(stored) === stableJson(entry.doc)) continue;
        tasks.push({
          entity_type: 'product',
          entity_id: decodePublicId('prd', entry.id) ?? '',
          channel_id: row.channel_id,
          operation: 'upsert',
          priority: DRIFT_PRIORITY,
        });
      }
    }
    return enqueueSearchTasks(
      environmentId,
      tasks.filter((task) => task.entity_id !== ''),
      now,
    );
  }

  /**
   * F22.7 §8.6: the nightly `boost_tags` refresh. When category-triggered rules with boosts or
   * buries were active or changed since `since`, every eligible product of the channels with a live
   * index is projected again (the projection computes the tags; selectors such as
   * `published_within_days` or `on_sale` change without a product event).
   */
  async function boostTags(environmentId: string, since: Date): Promise<number> {
    if (!(await hasBoostTagRules(since))) return 0;
    const now = ports.now();
    const live = await indexes.rows(
      sql`kind = 'storefront_products' and status = 'live' and channel_id is not null`,
    );
    const channels = [...new Set(live.flatMap((row) => (row.channel_id ? [row.channel_id] : [])))];
    let queued = 0;
    for (const channelId of channels) {
      let after: string | null = null;
      for (;;) {
        const ids = await ports.catalog.eligible(channelId, after, FAN_OUT_PAGE, now);
        if (ids.length === 0) break;
        queued += await enqueueSearchTasks(
          environmentId,
          ids.map((id) => ({
            entity_type: 'product' as const,
            entity_id: id,
            channel_id: channelId,
            operation: 'upsert' as const,
            priority: BOOST_TAGS_PRIORITY,
          })),
          now,
        );
        if (ids.length < FAN_OUT_PAGE) break;
        after = ids[ids.length - 1] ?? null;
      }
    }
    return queued;
  }

  return { batch, process, drift, claim, boostTags };
}

/** JSON with sorted keys, after a round trip (what the engine stores). */
export function stableJson(value: unknown): string {
  const normalize = (input: unknown): unknown => {
    if (Array.isArray(input)) return input.map(normalize);
    if (input && typeof input === 'object') {
      return Object.fromEntries(
        Object.entries(input as Record<string, unknown>)
          .filter(([, entry]) => entry !== undefined)
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([key, entry]) => [key, normalize(entry)]),
      );
    }
    return input;
  };
  return JSON.stringify(normalize(JSON.parse(JSON.stringify(value)) as unknown));
}
