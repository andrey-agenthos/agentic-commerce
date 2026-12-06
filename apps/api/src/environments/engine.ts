import { randomUUID } from 'node:crypto';
import { db, eq, runCrossEnv, runInScope, schema, sql } from '@commerce/db';
import { emitOrganizationEvent } from '@commerce/events';
import type { AuditWriter } from '../audit/ports.js';
import { environmentEventSnapshot } from './present.js';
import type { EnvironmentRow } from './present.js';
import type { ProviderRegistry } from './providers.js';

/** §8.8: 3 attempts, backoff 10 s / 60 s / 300 s, then `failed`. */
export const MAX_ATTEMPTS = 3;
export const DEFAULT_BACKOFF_MS: readonly number[] = [10_000, 60_000, 300_000];
const DEFAULT_LEASE_MS = 5 * 60_000;

export type EngineOptions = {
  providers: ProviderRegistry;
  audit: AuditWriter;
  /** Who holds the lease; one id per process. */
  owner?: string;
  leaseMs?: number;
  backoffMs?: readonly number[];
  onError?: (error: unknown) => void;
};

type Claimed = {
  id: string;
  organization_id: string;
  store_id: string;
  environment_id: string;
  attempts: number;
  params: Record<string, unknown>;
  steps: schema.OperationStep[];
};

export type RunOutcome = 'succeeded' | 'retry' | 'failed';

const INFRASTRUCTURE_STEPS = [
  'allocate_tenant',
  'create_search_index',
  'create_object_storage_prefix',
  'create_kms_key_alias',
] as const;

/**
 * F02.13, §8.8: runs the `provision` operations. An operation is claimed with a lease
 * (`FOR UPDATE SKIP LOCKED`, so API instances and workers can share the work), its steps run in
 * order, each recorded in `steps` and `progress_percent`, and a finished step is not run again on
 * a retry. The last step flips the environment to `active`.
 *
 * Search index, object storage and KMS alias are infrastructure that does not exist yet: the
 * steps are recorded and do nothing (91 rule 3). Module defaults come from the providers.
 */
export class ProvisioningEngine {
  readonly #owner: string;
  #timer: NodeJS.Timeout | undefined;
  #running = false;

  constructor(private readonly options: EngineOptions) {
    this.#owner = options.owner ?? `engine-${randomUUID()}`;
  }

  /** Polls until `stop()`. The timer does not keep the process alive. */
  start(intervalMs: number): void {
    if (this.#timer) return;
    this.#timer = setInterval(() => {
      if (this.#running) return;
      this.#running = true;
      this.runDue()
        .catch((error: unknown) => this.options.onError?.(error))
        .finally(() => {
          this.#running = false;
        });
    }, intervalMs);
    this.#timer.unref();
  }

  stop(): void {
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = undefined;
  }

  /** Runs every due operation, one after the other; returns how many it ran. */
  async runDue(limit = 25): Promise<number> {
    let ran = 0;
    while (ran < limit) {
      const claimed = await this.claim();
      if (!claimed) break;
      await this.execute(claimed);
      ran += 1;
    }
    return ran;
  }

  /** Takes the next due operation of any organization: pending and due, or running with an expired lease. */
  async claim(): Promise<Claimed | null> {
    const leaseSeconds = (this.options.leaseMs ?? DEFAULT_LEASE_MS) / 1000;
    return runCrossEnv('environment_operation_claim', async () => {
      const result = await db.execute<Claimed>(sql`
        update environment_operation set
          status = 'running',
          lease_owner = ${this.#owner},
          lease_expires_at = now() + make_interval(secs => ${leaseSeconds}),
          attempts = attempts + 1,
          started_at = coalesce(started_at, now()),
          scheduled_for = null,
          updated_at = now()
        where id = (
          select id from environment_operation
           where type = 'provision'
             and ((status = 'pending' and (scheduled_for is null or scheduled_for <= now()))
                  or (status = 'running' and lease_expires_at < now()))
           order by created_at
           limit 1
           for update skip locked)
        returning id, organization_id, store_id, environment_id, attempts, params, steps`);
      return result.rows[0] ?? null;
    });
  }

  async execute(op: Claimed): Promise<RunOutcome> {
    const scope = { kind: 'organization', organizationId: op.organization_id } as const;
    const loaded = await runInScope(scope, async () => {
      const [environment] = await db
        .select()
        .from(schema.environment)
        .where(eq(schema.environment.id, op.environment_id))
        .limit(1);
      const [store] = await db
        .select({ id: schema.store.id, name: schema.store.name })
        .from(schema.store)
        .where(eq(schema.store.id, op.store_id))
        .limit(1);
      return { environment, store };
    });
    const { environment, store } = loaded;
    if (!environment || !store) {
      await this.fail(op, 'ENVIRONMENT_MISSING', 'The environment of the operation is gone.', null);
      return 'failed';
    }
    if (op.attempts > MAX_ATTEMPTS) {
      await this.fail(op, 'ATTEMPTS_EXHAUSTED', 'The lease expired too many times.', environment);
      return 'failed';
    }

    const seeds = this.options.providers.toposort();
    const plan = [
      ...INFRASTRUCTURE_STEPS,
      ...seeds.map((provider) => `seed:${provider.key}`),
      'register_gateway_routes',
    ];
    const steps = new Map(op.steps.map((step) => [step.key, step]));
    try {
      for (const [index, key] of plan.entries()) {
        if (steps.get(key)?.status === 'succeeded') continue;
        const started = new Date().toISOString();
        steps.set(key, {
          key,
          status: 'running',
          started_at: started,
          finished_at: null,
          items_done: null,
          items_total: null,
        });
        await this.record(op, plan, steps, index);
        await this.runStep(key, op, environment, store, seeds);
        steps.set(key, {
          key,
          status: 'succeeded',
          started_at: started,
          finished_at: new Date().toISOString(),
          items_done: null,
          items_total: null,
        });
        await this.record(op, plan, steps, index + 1);
      }
      await this.succeed(op, environment, [...steps.values()]);
      return 'succeeded';
    } catch (error) {
      this.options.onError?.(error);
      const message = error instanceof Error ? error.message : String(error);
      if (op.attempts < MAX_ATTEMPTS) {
        await this.retryLater(op, message, [...steps.values()]);
        return 'retry';
      }
      await this.fail(op, 'PROVISIONING_FAILED', message, environment, [...steps.values()]);
      return 'failed';
    }
  }

  async #inScope<T>(organizationId: string, fn: () => Promise<T>): Promise<T> {
    return runInScope({ kind: 'organization', organizationId }, fn);
  }

  private async runStep(
    key: string,
    op: Claimed,
    environment: EnvironmentRow,
    store: { id: string; name: string },
    seeds: ReturnType<ProviderRegistry['toposort']>,
  ): Promise<void> {
    if (key === 'allocate_tenant') {
      // The scheduler picks a capacity-aware cell per region; there is one cell, `primary`, today.
      await this.#inScope(op.organization_id, () =>
        db
          .update(schema.environment)
          .set({ data_plane_cell: 'primary' })
          .where(eq(schema.environment.id, environment.id)),
      );
      return;
    }
    if (key.startsWith('seed:')) {
      const provider = seeds.find((candidate) => `seed:${candidate.key}` === key);
      if (!provider) return;
      await runInScope(
        { kind: 'environment', organizationId: op.organization_id, environmentId: environment.id },
        () =>
          provider.seed({
            environment: {
              id: environment.id,
              organizationId: environment.organization_id,
              storeId: environment.store_id,
              type: environment.type,
              regionCode: environment.region_code,
              name: environment.name,
            },
            store,
            params: op.params,
          }),
      );
    }
    // create_search_index, create_object_storage_prefix, create_kms_key_alias, register_gateway_routes:
    // nothing to do until those systems exist (the API host is derived from the slug).
  }

  private async record(
    op: Claimed,
    plan: readonly string[],
    steps: ReadonlyMap<string, schema.OperationStep>,
    done: number,
  ): Promise<void> {
    const list = plan.map(
      (key) =>
        steps.get(key) ?? {
          key,
          status: 'pending' as const,
          started_at: null,
          finished_at: null,
          items_done: null,
          items_total: null,
        },
    );
    const percent = Math.min(99, Math.floor((done / plan.length) * 100));
    await this.#inScope(op.organization_id, () =>
      db
        .update(schema.environmentOperation)
        .set({ steps: list, progress_percent: percent })
        .where(eq(schema.environmentOperation.id, op.id)),
    );
  }

  private async succeed(
    op: Claimed,
    environment: EnvironmentRow,
    steps: schema.OperationStep[],
  ): Promise<void> {
    await this.#inScope(op.organization_id, async () => {
      const now = new Date();
      const [activated] = await db
        .update(schema.environment)
        .set({
          status: 'active',
          status_reason: 'none',
          status_changed_at: now,
          provisioned_at: now,
        })
        .where(
          sql`${schema.environment.id} = ${environment.id} and ${schema.environment.status} = 'provisioning'`,
        )
        .returning();
      await db
        .update(schema.environmentOperation)
        .set({
          status: 'succeeded',
          progress_percent: 100,
          steps,
          finished_at: now,
          lease_owner: null,
          lease_expires_at: null,
          result: { environment_status: 'active' },
        })
        .where(eq(schema.environmentOperation.id, op.id));
      if (activated) await this.announceStatus(op, activated, 'provisioning', 'active', 'none');
    });
  }

  private async retryLater(
    op: Claimed,
    message: string,
    steps: schema.OperationStep[],
  ): Promise<void> {
    const backoff = this.options.backoffMs ?? DEFAULT_BACKOFF_MS;
    const wait = backoff[Math.min(op.attempts - 1, backoff.length - 1)] ?? 0;
    await this.#inScope(op.organization_id, () =>
      db
        .update(schema.environmentOperation)
        .set({
          status: 'pending',
          steps,
          error_message: message,
          // The database's clock decides when it is due (`claim` compares with `now()`); a client
          // clock that runs ahead of it would leave a zero-backoff retry not yet due.
          scheduled_for: sql`now() + make_interval(secs => ${wait / 1000})`,
          lease_owner: null,
          lease_expires_at: null,
        })
        .where(eq(schema.environmentOperation.id, op.id)),
    );
  }

  private async fail(
    op: Claimed,
    code: string,
    message: string,
    environment: EnvironmentRow | null,
    steps?: schema.OperationStep[],
  ): Promise<void> {
    await this.#inScope(op.organization_id, async () => {
      const now = new Date();
      await db
        .update(schema.environmentOperation)
        .set({
          status: 'failed',
          error_code: code,
          error_message: message,
          finished_at: now,
          lease_owner: null,
          lease_expires_at: null,
          ...(steps ? { steps } : {}),
        })
        .where(eq(schema.environmentOperation.id, op.id));
      if (!environment) return;
      const [failed] = await db
        .update(schema.environment)
        .set({ status: 'failed', status_reason: 'provisioning_error', status_changed_at: now })
        .where(
          sql`${schema.environment.id} = ${environment.id} and ${schema.environment.status} = 'provisioning'`,
        )
        .returning();
      if (failed)
        await this.announceStatus(op, failed, 'provisioning', 'failed', 'provisioning_error');
    });
  }

  private async announceStatus(
    op: Claimed,
    environment: EnvironmentRow,
    from: string,
    to: string,
    reason: string,
  ): Promise<void> {
    await emitOrganizationEvent({
      type: 'environment.status_changed',
      subject: { id: environment.id },
      data: { ...environmentEventSnapshot(environment), from, to, reason },
      actor: { type: 'system', id: null },
      correlationId: `op:${op.id}`,
    });
    await this.options.audit.write({
      operation: 'environment.status_changed',
      action: 'update',
      category: 'system',
      organizationId: environment.organization_id,
      storeId: environment.store_id,
      environmentId: environment.id,
      resource: { type: 'environment', id: environment.id, display: environment.name },
      actor: { type: 'system', id: null },
      before: { status: from },
      after: { status: to },
      context: { operation_id: op.id, reason },
      requestId: `op:${op.id}`,
    });
  }
}
