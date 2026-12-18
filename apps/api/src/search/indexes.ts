import { randomUUID } from 'node:crypto';
import { ApiError, encodePublicId, searchError, type SearchIndex } from '@commerce/contracts';
import { db, schema, sql, type SQL } from '@commerce/db';
import { emit, type EventContext } from '../attributes/support.js';
import type { SearchEngine } from './engine/contract.js';
import { SearchEngineError } from './engine/postgres-engine.js';
import {
  buildDocuments,
  indexSchema,
  indexSettings,
  schemaHash,
  type IndexSearchSettings,
  type ProjectionPorts,
} from './projection.js';
import type { SearchMembership } from './projection-ports.js';

// F22 §7.1 / §8.9 blue/green rebuilds (slice F22.3). A build runs in steps on the worker's tick:
// bulk load in batches of 500 (building), replay of what changed meanwhile (catching_up; the
// incremental tasks arrive with F22.4), checks (validating), then the atomic alias swap (live).
// The previous live version is retired and kept 24 h for rollback, then deleted.

type IndexRow = schema.SearchIndexRow;

export const BATCH_SIZE = 500;
export const ROLLBACK_HOURS = 24;
export const FAILED_RETENTION_DAYS = 7;
export const SETTINGS_DEBOUNCE_MS = 10 * 60 * 1000;
/** §7.1: a manual request does not supersede a build further along than this. */
const SUPERSEDE_LIMIT_PCT = 80;
/** §8.9: tolerated deviation of the document count from the eligible count. */
const COUNT_TOLERANCE = 0.005;
const IN_PROGRESS = ['building', 'catching_up', 'validating'] as const;
/** §7.1 catching_up: how long a finished bulk load waits for the due incremental tasks. */
const CATCH_UP_WAIT_MS = 60_000;

export type SearchIndexPorts = ProjectionPorts & {
  engine: () => SearchEngine;
  /** F03 plan limit on indexed products per channel; null = no limit. */
  maxDocuments: () => Promise<number | null>;
  /** Channels of the environment with their enabled locales (BR-F22-004). */
  channelLocales: () => Promise<{ id: string; locales: string[] }[]>;
  /** The merged settings an index of the channel is built with. */
  settingsFor: (channelId: string) => Promise<IndexSearchSettings & { settings_hash: string }>;
  now: () => Date;
  /** F22.4: member products of fan-out tasks. */
  membership: SearchMembership;
};

type Actor = { type: string; id: string | null } | null;

const iso = (value: Date | string | null) =>
  value === null ? null : new Date(value).toISOString();
const hours = (value: number) => value * 60 * 60 * 1000;

/** `e{env8}_c{chn8}_{locale}_products` (§5.1.6): stable per environment, channel and locale. */
export function aliasOf(environmentId: string, channelId: string, locale: string): string {
  const short = (id: string) => id.replaceAll('-', '').slice(0, 8);
  const tag = locale.toLowerCase().replaceAll(/[^a-z0-9]/g, '_');
  return `e${short(environmentId)}_c${short(channelId)}_${tag}_products`;
}

export function presentIndex(row: IndexRow): SearchIndex {
  const rollbackUntil =
    row.status === 'retired' && row.retired_at
      ? new Date(new Date(row.retired_at).getTime() + hours(ROLLBACK_HOURS)).toISOString()
      : null;
  return {
    id: encodePublicId('sxi', row.id),
    kind: row.kind,
    channel_id: row.channel_id ? encodePublicId('chn', row.channel_id) : null,
    locale: row.locale,
    alias: row.alias,
    physical_name: row.physical_name,
    index_version: row.index_version,
    engine: row.engine,
    status: row.status,
    reason: row.reason,
    schema_hash: row.schema_hash,
    settings_hash: row.settings_hash,
    expected_document_count: row.expected_document_count,
    document_count: row.document_count,
    progress_pct: Number(row.progress_pct),
    watermark_at: iso(row.watermark_at),
    build_started_at: iso(row.build_started_at),
    build_completed_at: iso(row.build_completed_at),
    promoted_at: iso(row.promoted_at),
    retired_at: iso(row.retired_at),
    rollback_until: rollbackUntil,
    error: row.error ?? null,
    triggered_by: row.triggered_by_type
      ? {
          type: row.triggered_by_type,
          id: row.triggered_by_id,
        }
      : null,
    created_at: new Date(row.created_at).toISOString(),
    updated_at: new Date(row.updated_at).toISOString(),
    version: row.version,
  };
}

export async function lockAlias(alias: string) {
  await db.execute(sql`select pg_advisory_xact_lock(hashtext(${`search_index:${alias}`}))`);
}

export function searchIndexService(ports: SearchIndexPorts) {
  const engine = () => ports.engine();

  async function rows(where: SQL) {
    return (
      await db.execute<IndexRow>(sql`select * from search_index where ${where} order by created_at`)
    ).rows;
  }

  async function update(id: string, set: Record<string, unknown>) {
    const [row] = await db
      .update(schema.searchIndex)
      .set({ ...set, version: sql`${schema.searchIndex.version} + 1`, updated_at: ports.now() })
      .where(sql`${schema.searchIndex.id} = ${id}`)
      .returning();
    if (!row) throw new ApiError({ code: 'NOT_FOUND' });
    return row;
  }

  async function fail(row: IndexRow, code: string, message: string, context: EventContext | null) {
    const failed = await update(row.id, {
      status: 'failed',
      failed_at: ports.now(),
      error: { code, message },
    });
    try {
      await engine().deleteIndex(row.physical_name);
    } catch {
      // The physical index goes with the 7-day cleanup.
    }
    await emit(context ?? systemContext(), 'search.index.build_failed', failed.id, {
      index_id: encodePublicId('sxi', failed.id),
      alias: failed.alias,
      error: { code, message },
    });
    return failed;
  }

  /** §8.9 `rebuild(alias, reason)`: a new building version of one channel × locale. */
  async function start(
    environmentId: string,
    channelId: string,
    locale: string,
    reason: IndexRow['reason'],
    actor: Actor,
    context: EventContext | null,
  ): Promise<IndexRow> {
    const alias = aliasOf(environmentId, channelId, locale);
    await lockAlias(alias);
    const inProgress = await rows(
      sql`alias = ${alias} and status in ('building', 'catching_up', 'validating')`,
    );
    for (const row of inProgress) {
      if (reason === 'manual' && Number(row.progress_pct) > SUPERSEDE_LIMIT_PCT) {
        throw searchError('SEARCH_REINDEX_IN_PROGRESS', 'alias', {
          alias,
          index_id: encodePublicId('sxi', row.id),
        });
      }
      await fail(row, 'SUPERSEDED', 'A newer build replaced it.', context);
    }
    const settings = await ports.settingsFor(channelId);
    const now = ports.now();
    const expected = await ports.catalog.countEligible(channelId, now);
    const max = await ports.maxDocuments();
    if (max !== null && expected > max) {
      throw new ApiError({
        code: 'PLAN_LIMIT_EXCEEDED',
        details: { limit: 'search.documents.max', max },
      });
    }
    const latest = await db.execute<{ v: number | null }>(
      sql`select max(index_version) as v from search_index where alias = ${alias}`,
    );
    const version = (latest.rows[0]?.v ?? 0) + 1;
    const physical = `${alias}_v${String(version)}`;
    const schemaDef = indexSchema();
    await engine().createIndex(physical, schemaDef, indexSettings(locale, settings));
    const [row] = await db
      .insert(schema.searchIndex)
      .values({
        kind: 'storefront_products',
        channel_id: channelId,
        locale,
        alias,
        physical_name: physical,
        index_version: version,
        engine: 'built_in',
        status: 'building',
        reason,
        schema_hash: schemaHash(schemaDef),
        settings_hash: settings.settings_hash,
        expected_document_count: expected,
        watermark_at: now,
        build_started_at: now,
        triggered_by_type: actor?.type as IndexRow['triggered_by_type'],
        triggered_by_id: actor?.id ?? null,
      })
      .returning();
    if (!row) throw new ApiError({ code: 'INTERNAL' });
    await emit(context ?? systemContext(), 'search.index.build_started', row.id, {
      index_id: encodePublicId('sxi', row.id),
      alias,
      kind: 'storefront_products',
      channel_id: encodePublicId('chn', channelId),
      locale,
      version,
      reason,
    });
    return row;
  }

  /** One bulk-load batch, or the next state of §7.1. Returns whether it should run again. */
  async function step(row: IndexRow): Promise<boolean> {
    const now = ports.now();
    if (row.status === 'building') {
      if (!row.channel_id) return false;
      await lockAlias(row.alias);
      const ids = await ports.catalog.eligible(row.channel_id, row.build_cursor, BATCH_SIZE, now);
      if (ids.length > 0) {
        const { upserts } = await buildDocuments(ports, row.channel_id, row.locale, ids, now);
        const result = await engine().bulk(
          [row.physical_name],
          upserts.map((entry) => ({ op: 'upsert' as const, id: entry.id, doc: entry.doc })),
        );
        if (result.failed.length > 0) {
          throw new SearchEngineError(
            'BAD_REQUEST',
            `${String(result.failed.length)} documents failed: ${result.failed[0]?.error ?? ''}`,
          );
        }
      }
      const count = await engine().count(row.physical_name);
      const expected = Math.max(row.expected_document_count ?? 0, 1);
      const done = ids.length < BATCH_SIZE;
      await update(row.id, {
        build_cursor: ids.at(-1) ?? row.build_cursor,
        document_count: count,
        progress_pct: String(done ? 100 : Math.min(99.99, (count / expected) * 100).toFixed(2)),
        ...(done ? { status: 'catching_up', build_completed_at: now } : {}),
      });
      return true;
    }
    if (row.status === 'catching_up') {
      if (!row.channel_id) return false;
      // §7.1 (F22.4): products the incremental indexer wrote while the bulk load ran are projected
      // again, so a batch read before a change cannot leave the older document behind.
      await lockAlias(row.alias);
      const replay = await db.execute<{ entity_id: string }>(sql`
        select distinct entity_id from search_index_task
        where locked_until = 'infinity' and channel_id = ${row.channel_id}
          and enqueued_at >= ${row.watermark_at ?? row.created_at}
        order by entity_id`);
      const ids = replay.rows.map((entry) => entry.entity_id);
      for (let offset = 0; offset < ids.length; offset += BATCH_SIZE) {
        const { upserts, deletes } = await buildDocuments(
          ports,
          row.channel_id,
          row.locale,
          ids.slice(offset, offset + BATCH_SIZE),
          now,
        );
        await engine().bulk(
          [row.physical_name],
          [
            ...upserts.map((entry) => ({ op: 'upsert' as const, id: entry.id, doc: entry.doc })),
            ...deletes.map((id) => ({ op: 'delete' as const, id })),
          ],
        );
      }
      // Tasks still due are written to this version too (dual write); wait for them, a minute at most.
      const due = await db.execute(sql`
        select 1 from search_index_task
        where index_kind = 'storefront_products' and not_before <= ${now}
          and (channel_id is null or channel_id = ${row.channel_id}) limit 1`);
      const since = row.build_completed_at ? new Date(row.build_completed_at).getTime() : 0;
      if (due.rows.length > 0 && now.getTime() - since < CATCH_UP_WAIT_MS) return false;
      await update(row.id, { status: 'validating' });
      return true;
    }
    if (row.status === 'validating') {
      if (!row.channel_id) return false;
      const count = await engine().count(row.physical_name);
      const expected = await ports.catalog.countEligible(row.channel_id, now);
      const deviation = expected === 0 ? count : Math.abs(count - expected) / expected;
      if (deviation > COUNT_TOLERANCE) {
        await fail(
          row,
          'DOCUMENT_COUNT_MISMATCH',
          `Indexed ${String(count)} of ${String(expected)} products.`,
          null,
        );
        return false;
      }
      await promote(row, false, null, count);
      return false;
    }
    return false;
  }

  async function promote(
    row: IndexRow,
    rollback: boolean,
    context: EventContext | null,
    count?: number,
  ) {
    const now = ports.now();
    await lockAlias(row.alias);
    const [previous] = await rows(sql`alias = ${row.alias} and status = 'live'`);
    if (previous) await update(previous.id, { status: 'retired', retired_at: now });
    await engine().swapAlias(row.alias, row.physical_name);
    const live = await update(row.id, {
      status: 'live',
      promoted_at: now,
      retired_at: null,
      progress_pct: '100',
      ...(count === undefined ? {} : { document_count: count }),
    });
    const started = row.build_started_at ? new Date(row.build_started_at).getTime() : null;
    await emit(context ?? systemContext(), 'search.index.promoted', live.id, {
      index_id: encodePublicId('sxi', live.id),
      alias: live.alias,
      version: live.index_version,
      previous_version: previous ? previous.index_version : null,
      rollback,
      document_count: live.document_count,
      build_seconds:
        rollback || started === null ? null : Math.round((now.getTime() - started) / 1000),
    });
    return live;
  }

  /** Retired versions past the rollback window and old failures go away (§7.1). */
  async function sweep(): Promise<number> {
    const now = ports.now();
    // Replay records (F22.4) are kept while a build of their channel can still need them.
    await db.execute(sql`
      delete from search_index_task t
      where t.locked_until = 'infinity' and not exists (
        select 1 from search_index i
        where i.channel_id = t.channel_id and i.status in ('building', 'catching_up'))`);
    const expired = await rows(sql`
      (status = 'retired' and retired_at < ${new Date(now.getTime() - hours(ROLLBACK_HOURS))})
      or (status = 'failed' and failed_at < ${new Date(now.getTime() - hours(24 * FAILED_RETENTION_DAYS))})`);
    for (const row of expired) {
      try {
        await engine().deleteIndex(row.physical_name);
      } catch {
        // Already gone.
      }
      await update(row.id, { status: 'deleted' });
    }
    return expired.length;
  }

  /** BR-F22-004: a build for every channel × locale without a live or building version. */
  async function ensure(environmentId: string): Promise<IndexRow[]> {
    const started: IndexRow[] = [];
    const existing = await rows(sql`status not in ('failed', 'deleted', 'retired')`);
    const any = (await db.execute(sql`select 1 from search_index limit 1`)).rows.length > 0;
    const covered = new Set(existing.map((row) => `${row.channel_id ?? ''}:${row.locale}`));
    for (const channel of await ports.channelLocales()) {
      for (const locale of channel.locales) {
        if (covered.has(`${channel.id}:${locale}`)) continue;
        started.push(
          await db.transaction(() =>
            start(environmentId, channel.id, locale, any ? 'channel_added' : 'initial', null, null),
          ),
        );
      }
    }
    return started;
  }

  /** BR-F22-006: settings changes that need a reindex, debounced 10 minutes. */
  async function settingsRebuilds(environmentId: string, force = false): Promise<IndexRow[]> {
    const due = force ? ports.now() : new Date(ports.now().getTime() - SETTINGS_DEBOUNCE_MS);
    const pending = await db.execute<{ id: string; channel_id: string | null }>(sql`
      select id, channel_id from search_settings
      where reindex_required and updated_at <= ${due}`);
    if (pending.rows.length === 0) return [];
    const channels = await ports.channelLocales();
    const all = pending.rows.some((row) => row.channel_id === null);
    const affected = new Set(
      pending.rows.flatMap((row) => (row.channel_id ? [row.channel_id] : [])),
    );
    const started: IndexRow[] = [];
    for (const channel of channels) {
      if (!all && !affected.has(channel.id)) continue;
      for (const locale of channel.locales) {
        started.push(
          await db.transaction(() =>
            start(environmentId, channel.id, locale, 'settings_change', null, null),
          ),
        );
      }
    }
    await db.execute(sql`
      update search_settings set reindex_required = false
      where id = any(${sql.param(pending.rows.map((row) => row.id))}::uuid[])`);
    return started;
  }

  /** Runs the in-progress builds of the environment until `deadline`. */
  async function advance(deadline: number): Promise<number> {
    let steps = 0;
    const waiting = new Set<string>();
    for (;;) {
      const [row] = (await rows(sql`status in ('building', 'catching_up', 'validating')`)).filter(
        (entry) => !waiting.has(entry.id),
      );
      if (!row || Date.now() > deadline) return steps;
      try {
        const again = await db.transaction(() => step(row));
        if (!again) waiting.add(row.id);
      } catch (error) {
        await db.transaction(() =>
          fail(
            row,
            'ENGINE_ERROR',
            error instanceof Error ? error.message.slice(0, 500) : String(error),
            null,
          ),
        );
      }
      steps += 1;
    }
  }

  return {
    rows,
    start,
    step,
    promote,
    fail,
    sweep,
    ensure,
    settingsRebuilds,
    advance,
    inProgress: IN_PROGRESS,
  };
}

const SYSTEM_PRINCIPAL = { actor: { type: 'system', id: null } } as const;

export function systemContext(): EventContext {
  return { requestId: randomUUID(), principal: SYSTEM_PRINCIPAL };
}
