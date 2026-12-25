import { db, runCrossEnv } from './client.js';
import { sql } from 'drizzle-orm';

/**
 * Deletes expired idempotency records of every organization (F04 §5.14, retention 24 h). Run by
 * the worker periodically; an expired record is ignored by the middleware in the meantime.
 */
export function purgeExpiredIdempotency(): Promise<number> {
  return runCrossEnv('idempotency_purge', async () => {
    const result = await db.execute(sql`delete from idempotency_record where expires_at < now()`);
    return result.rowCount ?? 0;
  });
}

/** Months of `mcp_tool_call` partitions kept ahead of today. An insert with no partition fails. */
export const MCP_PARTITION_MONTHS_AHEAD = 12;

/** Makes sure the `mcp_tool_call` partitions from last month to `monthsAhead` months ahead exist. */
export function ensureMcpToolCallPartitions(
  monthsAhead: number = MCP_PARTITION_MONTHS_AHEAD,
  now: Date = new Date(),
): Promise<string[]> {
  return runCrossEnv('mcp_partitions', async () => {
    const names: string[] = [];
    for (let offset = -1; offset <= monthsAhead; offset += 1) {
      const month = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + offset, 1));
      const result = await db.execute<{ name: string }>(
        sql`select create_mcp_tool_call_partition(${month.toISOString().slice(0, 10)}::date) as name`,
      );
      const name = result.rows[0]?.name;
      if (name) names.push(name);
    }
    return names;
  });
}

/** Months of `audit_log_entry` partitions kept ahead of today (F02 5.12). */
export const AUDIT_PARTITION_MONTHS_AHEAD = 12;

/** Makes sure the `audit_log_entry` partitions from last month to `monthsAhead` months ahead exist. */
export function ensureAuditPartitions(
  monthsAhead: number = AUDIT_PARTITION_MONTHS_AHEAD,
  now: Date = new Date(),
): Promise<string[]> {
  return runCrossEnv('audit_partitions', async () => {
    const names: string[] = [];
    for (let offset = -1; offset <= monthsAhead; offset += 1) {
      const month = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + offset, 1));
      const result = await db.execute<{ name: string }>(
        sql`select create_audit_log_entry_partition(${month.toISOString().slice(0, 10)}::date) as name`,
      );
      const name = result.rows[0]?.name;
      if (name) names.push(name);
    }
    return names;
  });
}

/** Months of `variant_price_history` partitions kept ahead of today (F07 5.7). */
export const PRICE_HISTORY_PARTITION_MONTHS_AHEAD = 12;

/** Makes sure the `variant_price_history` partitions from last month to `monthsAhead` ahead exist. */
export function ensurePriceHistoryPartitions(
  monthsAhead: number = PRICE_HISTORY_PARTITION_MONTHS_AHEAD,
  now: Date = new Date(),
): Promise<string[]> {
  return runCrossEnv('price_history_partitions', async () => {
    const names: string[] = [];
    for (let offset = -1; offset <= monthsAhead; offset += 1) {
      const month = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + offset, 1));
      const result = await db.execute<{ name: string }>(
        sql`select create_variant_price_history_partition(${month.toISOString().slice(0, 10)}::date) as name`,
      );
      const name = result.rows[0]?.name;
      if (name) names.push(name);
    }
    return names;
  });
}

/** Months of `stock_movement` partitions kept ahead of today (F10 5.8). */
export const STOCK_MOVEMENT_PARTITION_MONTHS_AHEAD = 12;

/** Makes sure the `stock_movement` partitions from last month to `monthsAhead` ahead exist. */
export function ensureStockMovementPartitions(
  monthsAhead: number = STOCK_MOVEMENT_PARTITION_MONTHS_AHEAD,
  now: Date = new Date(),
): Promise<string[]> {
  return runCrossEnv('stock_movement_partitions', async () => {
    const names: string[] = [];
    for (let offset = -1; offset <= monthsAhead; offset += 1) {
      const month = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + offset, 1));
      const result = await db.execute<{ name: string }>(
        sql`select create_stock_movement_partition(${month.toISOString().slice(0, 10)}::date) as name`,
      );
      const name = result.rows[0]?.name;
      if (name) names.push(name);
    }
    return names;
  });
}

/** Months of `search_query_log` partitions kept ahead of today (F22 5.1.5). */
export const SEARCH_QUERY_LOG_PARTITION_MONTHS_AHEAD = 12;

/** Makes sure the `search_query_log` partitions from last month to `monthsAhead` ahead exist. */
export function ensureSearchQueryLogPartitions(
  monthsAhead: number = SEARCH_QUERY_LOG_PARTITION_MONTHS_AHEAD,
  now: Date = new Date(),
): Promise<string[]> {
  return runCrossEnv('search_query_log_partitions', async () => {
    const names: string[] = [];
    for (let offset = -1; offset <= monthsAhead; offset += 1) {
      const month = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + offset, 1));
      const result = await db.execute<{ name: string }>(
        sql`select create_search_query_log_partition(${month.toISOString().slice(0, 10)}::date) as name`,
      );
      const name = result.rows[0]?.name;
      if (name) names.push(name);
    }
    return names;
  });
}

/** Idle limit and lifetime of an MCP session (F04 7.7). */
export const MCP_IDLE_TIMEOUT_MINUTES = 30;
export const MCP_MAX_LIFETIME_HOURS = 24;

/** Marks active MCP sessions that are idle or past their lifetime as expired. Returns how many. */
export function expireMcpSessions(): Promise<number> {
  return runCrossEnv('mcp_session_expiry', async () => {
    const result = await db.execute(sql`
      update mcp_session set status = 'expired', ended_at = now(),
        end_reason = case when started_at < now() - make_interval(hours => ${MCP_MAX_LIFETIME_HOURS})
                          then 'max_lifetime' else 'idle_timeout' end
      where status = 'active'
        and (last_activity_at < now() - make_interval(mins => ${MCP_IDLE_TIMEOUT_MINUTES})
             or started_at < now() - make_interval(hours => ${MCP_MAX_LIFETIME_HOURS}))`);
    return result.rowCount ?? 0;
  });
}
