import { and, asc, gte, lt, sql } from 'drizzle-orm';
import { verifyChain, type ChainRow, type ChainVerdict } from './audit-chain.js';
import { db, runCrossEnv, runInScope } from './client.js';
import * as schema from './schema/index.js';

const PURGE_BATCH = 5000;

/** Organizations whose audit entries the daily jobs look at. */
function organizationIds(): Promise<string[]> {
  return runCrossEnv('audit_retention', async () => {
    const rows = await db
      .select({ id: schema.organization.id })
      .from(schema.organization)
      .where(sql`${schema.organization.status} <> 'deleted'`);
    return rows.map((row) => row.id);
  });
}

/**
 * BR-F02-93: deletes the audit entries older than the retention of each organization, in batches.
 * `retentionDaysFor` is F03's `audit_log.retention_days`. Whole partitions older than the
 * platform maximum are dropped by the partition job (F02.10), not here.
 */
export async function purgeAuditLog(
  retentionDaysFor: (organizationId: string) => number | Promise<number>,
  now: Date = new Date(),
): Promise<{ organizations: number; deleted: number }> {
  let deleted = 0;
  const ids = await organizationIds();
  for (const organizationId of ids) {
    const days = await retentionDaysFor(organizationId);
    const cutoff = new Date(now.getTime() - days * 86_400_000);
    await runInScope({ kind: 'organization', organizationId }, async () => {
      for (;;) {
        const result = await db.execute(sql`
          delete from audit_log_entry where (id, occurred_at) in (
            select id, occurred_at from audit_log_entry where occurred_at < ${cutoff} limit ${PURGE_BATCH})`);
        const count = result.rowCount ?? 0;
        deleted += count;
        if (count < PURGE_BATCH) break;
      }
    });
  }
  return { organizations: ids.length, deleted };
}

export type MonthVerdict = { region: string; verdict: ChainVerdict };

/**
 * BR-F02-92: verifies every (region, month) chain of the organization in the open organization
 * scope. `truncatedHead` is true when retention may have removed the oldest entries of the month.
 */
export async function verifyAuditMonth(
  month: Date,
  options: { truncatedHead?: boolean } = {},
): Promise<MonthVerdict[]> {
  const from = new Date(Date.UTC(month.getUTCFullYear(), month.getUTCMonth(), 1));
  const to = new Date(Date.UTC(month.getUTCFullYear(), month.getUTCMonth() + 1, 1));
  const rows = await db
    .select()
    .from(schema.auditLogEntry)
    .where(
      and(gte(schema.auditLogEntry.occurred_at, from), lt(schema.auditLogEntry.occurred_at, to)),
    )
    .orderBy(asc(schema.auditLogEntry.occurred_at), asc(schema.auditLogEntry.id));
  const byRegion = new Map<string, ChainRow[]>();
  for (const row of rows) {
    byRegion.set(row.region_code, [...(byRegion.get(row.region_code) ?? []), row]);
  }
  return [...byRegion].map(([region, chain]) => ({ region, verdict: verifyChain(chain, options) }));
}

export type BrokenChain = {
  organizationId: string;
  region: string;
  month: string;
  brokenAt: string;
  reason: string;
};

/**
 * The daily job of BR-F02-92: verifies the current and the previous month of every organization
 * and reports each broken chain through `onBroken` (platform incident + Owner notification are the
 * caller's: F03/F01 notification ports do not exist yet).
 */
export async function verifyAuditChains(
  options: {
    now?: Date;
    retentionDaysFor?: (organizationId: string) => number | Promise<number>;
    onBroken?: (broken: BrokenChain) => void | Promise<void>;
  } = {},
): Promise<{ organizations: number; chains: number; broken: BrokenChain[] }> {
  const now = options.now ?? new Date();
  const broken: BrokenChain[] = [];
  let chains = 0;
  const ids = await organizationIds();
  for (const organizationId of ids) {
    const days = options.retentionDaysFor ? await options.retentionDaysFor(organizationId) : null;
    const cutoff = days === null ? null : new Date(now.getTime() - days * 86_400_000);
    const verdicts = await runInScope({ kind: 'organization', organizationId }, async () => {
      const out: { month: Date; results: MonthVerdict[] }[] = [];
      for (const offset of [-1, 0]) {
        const month = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + offset, 1));
        const truncatedHead = cutoff !== null && cutoff > month;
        out.push({ month, results: await verifyAuditMonth(month, { truncatedHead }) });
      }
      return out;
    });
    for (const { month, results } of verdicts) {
      for (const { region, verdict } of results) {
        chains += 1;
        if (verdict.ok) continue;
        const entry: BrokenChain = {
          organizationId,
          region,
          month: month.toISOString().slice(0, 7),
          brokenAt: verdict.brokenAt,
          reason: verdict.reason,
        };
        broken.push(entry);
        await options.onBroken?.(entry);
      }
    }
  }
  return { organizations: ids.length, chains, broken };
}
