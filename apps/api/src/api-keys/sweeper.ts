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
 * each warning to once). Environment keys only; organization keys follow with F04.4.
 */
export function apiKeySweeper(deps: ApiKeySweepDeps) {
  const now = deps.now ?? (() => new Date());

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
      return total;
    },
  };
}
