import { db, runInScope, sql } from '@commerce/db';

/** Plan entitlement: the hard cap on MCP calls per calendar month (trial plans, F04 §9.5.8). */
export const ENTITLEMENT_MONTHLY_HARD_CAP = 'mcp.monthly_calls_hard_cap';

/** First instant of the next UTC month: when the monthly meter resets. */
export function nextMonthStart(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
}

function monthStart(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
}

/** Where the month's metered calls are counted. F03 replaces it with the `mcp_calls` meter. */
export type McpUsageReader = {
  callsThisMonth(environment: { id: string; organizationId: string }, since: Date): Promise<number>;
};

/** Counts the metered rows (`cost_units > 0`) of `mcp_tool_call`, the source F03 meters from. */
export class PostgresMcpUsage implements McpUsageReader {
  callsThisMonth(
    environment: { id: string; organizationId: string },
    since: Date,
  ): Promise<number> {
    return runInScope(
      { kind: 'organization', organizationId: environment.organizationId },
      async () => {
        const rows = await db.execute<{ calls: string }>(sql`
        select count(*) as calls from mcp_tool_call
        where environment_id = ${environment.id}::uuid and started_at >= ${since} and cost_units > 0`);
        return Number(rows.rows[0]?.calls ?? 0);
      },
    );
  }
}

const REFRESH_MS = 60_000;

/**
 * Admission against the monthly hard cap. The count is read from the log once a minute and
 * advanced locally between reads, so a call never waits for a count over the whole month.
 */
export class McpQuota {
  readonly #counts = new Map<string, { month: number; calls: number; readAt: number }>();

  constructor(
    private readonly usage: McpUsageReader,
    private readonly now: () => Date = () => new Date(),
  ) {}

  /** Returns the reset time when the cap is used up, else null; counts the call when it may run. */
  async admit(
    environment: { id: string; organizationId: string },
    cap: number | undefined,
  ): Promise<Date | null> {
    if (cap === undefined) return null;
    const now = this.now();
    const month = monthStart(now);
    let entry = this.#counts.get(environment.id);
    if (!entry || entry.month !== month.getTime() || now.getTime() - entry.readAt > REFRESH_MS) {
      entry = {
        month: month.getTime(),
        calls: await this.usage.callsThisMonth(environment, month),
        readAt: now.getTime(),
      };
      this.#counts.set(environment.id, entry);
    }
    if (entry.calls >= cap) return nextMonthStart(now);
    entry.calls += 1;
    return null;
  }
}
