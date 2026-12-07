import { db, runCrossEnv, runInScope, schema, sql } from '@commerce/db';
import { presentKey } from './api-keys.handlers.js';
import type { ApiKeyEvents, ApiKeyNotifier } from './ports.js';

export const API_KEY_SWEEP_JOB = 'api_keys.sweep';

const DAY = 86_400_000;
const SYSTEM = { type: 'system', id: null } as const;

export type ApiKeySweepDeps = {
  events: ApiKeyEvents;
  notifier: ApiKeyNotifier;
  now?: () => Date;
};

/**
 * BR-F04-08 and 7.1: every tick (5 min) expires keys past `expires_at`, revokes rolled-over keys
 * whose overlap ended (`rotation`), and warns 14 days and 1 day ahead (`expiry_notified_at` keeps
 * each warning to once). Organization keys (F04.4) are expired and revoked the same way but raise no
 * events (org-scoped credential events go to the audit log only, F04 §10) and are not warned about
 * yet; personal access tokens past `expires_at` are marked `expired`. The authenticators refuse
 * expired and rolled-over credentials by time, so this only keeps the status truthful.
 */
export function apiKeySweeper(deps: ApiKeySweepDeps) {
  const now = deps.now ?? (() => new Date());

  async function sweepOrganizationKeys(
    at: Date,
    total: { expired: number; revoked: number; warned: number },
  ): Promise<void> {
    const stamp = at.toISOString();
    const due = await runCrossEnv('api_key_expiry', async () => {
      const result = await db.execute<{ id: string; organization_id: string }>(sql`
          select id, organization_id from api_key
          where environment_id is null and status in ('active', 'rolling_expiry')
            and (expires_at <= ${stamp}::timestamptz
                 or (status = 'rolling_expiry' and overlap_ends_at <= ${stamp}::timestamptz))
          order by id limit 500`);
      return result.rows;
    });
    for (const row of due) {
      await runInScope({ kind: 'organization', organizationId: row.organization_id }, async () => {
        const [key] = await db
          .select()
          .from(schema.apiKey)
          .where(sql`${schema.apiKey.id} = ${row.id}`)
          .for('update', { skipLocked: true });
        if (!key || (key.status !== 'active' && key.status !== 'rolling_expiry')) return;
        const overlapEnded =
          key.status === 'rolling_expiry' && key.overlap_ends_at && key.overlap_ends_at <= at;
        const expired = key.expires_at && key.expires_at <= at;
        if (!overlapEnded && !expired) return;
        await db
          .update(schema.apiKey)
          .set(
            expired && !overlapEnded
              ? { status: 'expired', version: sql`${schema.apiKey.version} + 1` }
              : {
                  status: 'revoked',
                  revoked_at: at,
                  revoked_by_type: 'system',
                  revoke_reason: 'rotation',
                  version: sql`${schema.apiKey.version} + 1`,
                },
          )
          .where(sql`${schema.apiKey.id} = ${key.id}`);
        total[expired && !overlapEnded ? 'expired' : 'revoked'] += 1;
      });
    }
  }

  return {
    async tick(): Promise<{ expired: number; revoked: number; warned: number }> {
      const at = now();
      const horizon = new Date(at.getTime() + 14 * DAY).toISOString();
      const due = await runCrossEnv('api_key_expiry', async () => {
        const result = await db.execute<{
          id: string;
          organization_id: string;
          environment_id: string;
        }>(sql`
          select id, organization_id, environment_id from api_key
          where environment_id is not null and status in ('active', 'rolling_expiry')
            and (expires_at <= ${horizon}::timestamptz
                 or (status = 'rolling_expiry' and overlap_ends_at <= ${new Date(at.getTime() + DAY).toISOString()}::timestamptz))
          order by id limit 500`);
        return result.rows;
      });
      const total = { expired: 0, revoked: 0, warned: 0 };
      for (const row of due) {
        const outcome = await runInScope(
          {
            kind: 'environment',
            organizationId: row.organization_id,
            environmentId: row.environment_id,
          },
          async () => {
            const [key] = await db
              .select()
              .from(schema.apiKey)
              .where(sql`${schema.apiKey.id} = ${row.id}`)
              .for('update', { skipLocked: true });
            if (!key || (key.status !== 'active' && key.status !== 'rolling_expiry')) return null;
            const expiresAt = key.expires_at;
            const overlapEnds = key.status === 'rolling_expiry' ? key.overlap_ends_at : null;
            if (expiresAt && expiresAt <= at && (!overlapEnds || expiresAt <= overlapEnds)) {
              const [updated] = await db
                .update(schema.apiKey)
                .set({ status: 'expired', version: sql`${schema.apiKey.version} + 1` })
                .where(sql`${schema.apiKey.id} = ${key.id}`)
                .returning();
              await deps.events.emit('api_key.expired', {
                api_key: presentKey(updated ?? key),
                actor: SYSTEM,
              });
              return 'expired' as const;
            }
            if (overlapEnds && overlapEnds <= at) {
              const [updated] = await db
                .update(schema.apiKey)
                .set({
                  status: 'revoked',
                  revoked_at: at,
                  revoked_by_type: 'system',
                  revoke_reason: 'rotation',
                  version: sql`${schema.apiKey.version} + 1`,
                })
                .where(sql`${schema.apiKey.id} = ${key.id}`)
                .returning();
              await deps.events.emit('api_key.revoked', {
                api_key: presentKey(updated ?? key),
                reason: 'rotation',
                actor: SYSTEM,
              });
              return 'revoked' as const;
            }
            // Warnings: 14 d and 1 d before the end; a rollover only when its overlap was over 1 h
            // and only with the 1 d warning.
            const rolled =
              (key.private_metadata as { rotation_overlap_ms?: number }).rotation_overlap_ms ?? 0;
            const target = overlapEnds ?? expiresAt;
            if (!target || (overlapEnds && rolled <= 3_600_000)) return null;
            const last = key.expiry_notified_at;
            const stage =
              !overlapEnds &&
              at.getTime() >= target.getTime() - 14 * DAY &&
              (!last || last.getTime() < target.getTime() - 14 * DAY)
                ? 14
                : at.getTime() >= target.getTime() - DAY &&
                    (!last || last.getTime() < target.getTime() - DAY)
                  ? 1
                  : null;
            if (stage === null) return null;
            await db
              .update(schema.apiKey)
              .set({ expiry_notified_at: at })
              .where(sql`${schema.apiKey.id} = ${key.id}`);
            await deps.events.emit('api_key.expiring', {
              api_key: presentKey(key),
              expires_at: target.toISOString(),
              actor: SYSTEM,
            });
            await deps.notifier.expiring({
              environmentId: row.environment_id,
              keyId: key.id,
              name: key.name,
              endsAt: target,
              stage,
            });
            return 'warned' as const;
          },
        );
        if (outcome) total[outcome] += 1;
      }
      await sweepOrganizationKeys(at, total);
      await runInScope({ kind: 'platform' }, () =>
        db
          .update(schema.personalAccessToken)
          .set({ status: 'expired', revoke_reason: 'expired' })
          .where(
            sql`${schema.personalAccessToken.status} = 'active' and ${schema.personalAccessToken.expires_at} <= ${at.toISOString()}::timestamptz`,
          ),
      );
      return total;
    },
  };
}
