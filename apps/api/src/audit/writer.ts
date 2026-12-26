import { decodePublicId } from '@commerce/contracts';
import { beforeCommit, db, eq, newId, schema, sql } from '@commerce/db';
import type { AuditEntry, AuditWriter } from './ports.js';
import { buildDiff } from './diff.js';
import { entryHash, monthWindow, type HashedEntry } from './chain.js';

const HOUR_ACTIVITY_DEBOUNCE = '1 hour';

function uuidOrNull(value: unknown, prefix?: string): string | null {
  if (typeof value !== 'string') return null;
  const decoded = prefix === undefined ? undefined : decodePublicId(prefix, value);
  const candidate = decoded ?? value;
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(candidate)
    ? candidate
    : null;
}

/**
 * F02.10: writes `audit_log_entry` in the caller's transaction (§8.12, E21): the entry commits
 * with the mutation or not at all. The row is inserted just before the commit (`beforeCommit`), so
 * it is not readable inside the transaction that writes it. Needs an open organization or
 * environment scope, like any organization table.
 *
 * Storage routing: the entry lives in the region of its environment, else the organization's home
 * region; that region is part of the chain key. Every region is one database today, so routing is
 * the `region_code` column; a deployment with a database per region swaps this class.
 */
export class DatabaseAuditWriter implements AuditWriter {
  private readonly regions = new Map<string, string>();

  constructor(private readonly now: () => Date = () => new Date()) {}

  async write(entry: AuditEntry): Promise<void> {
    const region = await this.regionOf(entry.organizationId, entry.environmentId ?? null);
    const via: Record<string, unknown> = entry.via ?? {};
    // Built now, from the states the caller has now; only the place in the chain waits for the commit.
    const facts: Omit<HashedEntry, 'occurred_at'> = {
      id: newId(),
      organization_id: entry.organizationId,
      store_id: entry.storeId ?? null,
      environment_id: entry.environmentId ?? null,
      region_code: region,
      category: entry.category ?? 'mutation',
      operation: entry.operation,
      action: entry.action,
      resource_type: entry.resource.type,
      resource_id: entry.resource.id,
      resource_display: entry.resource.display?.slice(0, 256) ?? null,
      parent_resource_type: entry.resource.parent?.type ?? null,
      parent_resource_id: entry.resource.parent?.id ?? null,
      outcome: entry.outcome ?? 'success',
      error_code: entry.errorCode ?? null,
      changes: buildDiff(entry.before, entry.after, entry.schema),
      context: {
        ...entry.context,
        ...(via['acting_as'] === undefined ? {} : { acting_as: via['acting_as'] }),
      },
      actor_type: entry.actor.type,
      actor_id: entry.actor.id,
      actor_display: entry.actor.display?.slice(0, 256) ?? null,
      impersonator_user_id: entry.impersonation?.userId ?? null,
      support_access_grant_id: entry.impersonation?.supportAccessGrantId ?? null,
      session_id: entry.sessionId ?? null,
      api_key_id: entry.apiKeyId ?? null,
      personal_access_token_id: null,
      app_id: null,
      oauth_client_id: null,
      mcp_session_id: uuidOrNull(via['mcp_session_id'], 'mcs'),
      channel_id: entry.resource.channelId ?? null,
      ip: entry.ip ?? null,
      user_agent: entry.userAgent?.slice(0, 512) ?? null,
      geo_country: null,
      request_id: entry.requestId,
    };
    beforeCommit(() => this.append(facts));
  }

  /** Links the entry to the chain, as one of the last statements of the transaction. */
  private async append(facts: Omit<HashedEntry, 'occurred_at'>): Promise<void> {
    const month = monthWindow(this.now());
    // One writer at a time per chain: the head is read and extended under this lock, which the
    // transaction releases at its end. Taken before the commit only, so it is held briefly and
    // never while waiting for a row of the business tables.
    await db.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${`audit|${facts.organization_id}|${facts.region_code}|${month.from.toISOString()}`}, 0))`,
    );
    const head = await db
      .select({ hash: schema.auditLogEntry.hash, occurred_at: schema.auditLogEntry.occurred_at })
      .from(schema.auditLogEntry)
      .where(
        sql`${schema.auditLogEntry.organization_id} = ${facts.organization_id}
          and ${schema.auditLogEntry.region_code} = ${facts.region_code}
          and ${schema.auditLogEntry.occurred_at} >= ${month.from}
          and ${schema.auditLogEntry.occurred_at} < ${month.to}`,
      )
      .orderBy(sql`${schema.auditLogEntry.occurred_at} desc`)
      .limit(1);
    const previous = head[0];
    // Strictly after the head, so the chain order is the time order even if clocks disagree.
    let occurredAt = this.now();
    if (previous && occurredAt.getTime() <= previous.occurred_at.getTime()) {
      occurredAt = new Date(previous.occurred_at.getTime() + 1);
    }
    const hashed: HashedEntry = { ...facts, occurred_at: occurredAt };
    const hashPrev = previous?.hash ?? null;
    await db.insert(schema.auditLogEntry).values({
      ...hashed,
      actor_type: hashed.actor_type as (typeof schema.AUDIT_ACTOR_TYPES)[number],
      category: hashed.category as (typeof schema.AUDIT_CATEGORIES)[number],
      action: hashed.action as (typeof schema.AUDIT_ACTIONS)[number],
      outcome: hashed.outcome as (typeof schema.AUDIT_OUTCOMES)[number],
      hash_prev: hashPrev,
      hash: entryHash(hashed, hashPrev),
    });

    // `last_admin_activity_at` feeds the inactivity scanner (F03): once an hour is enough.
    if (facts.environment_id && facts.category === 'mutation') {
      await db.execute(
        sql`update environment set last_admin_activity_at = now()
             where id = ${facts.environment_id}
               and (last_admin_activity_at is null
                    or last_admin_activity_at < now() - ${HOUR_ACTIVITY_DEBOUNCE}::interval)`,
      );
    }
  }

  private async regionOf(organizationId: string, environmentId: string | null): Promise<string> {
    const key = environmentId ?? organizationId;
    const known = this.regions.get(key);
    if (known) return known;
    let code: string | undefined;
    if (environmentId) {
      const rows = await db
        .select({ code: schema.environment.region_code })
        .from(schema.environment)
        .where(eq(schema.environment.id, environmentId))
        .limit(1);
      code = rows[0]?.code;
    }
    if (!code) {
      const rows = await db
        .select({ code: schema.organization.home_region_code })
        .from(schema.organization)
        .where(eq(schema.organization.id, organizationId))
        .limit(1);
      code = rows[0]?.code;
    }
    if (!code) throw new Error(`Audit: no region for organization ${organizationId}.`);
    this.regions.set(key, code);
    return code;
  }
}
