import { AsyncLocalStorage } from 'node:async_hooks';
import { sql } from 'drizzle-orm';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { CROSS_ENV_REASONS, type CrossEnvReason } from './cross-env.js';
import { ScopeError } from './errors.js';
import { isUuid } from './id.js';
import * as schema from './schema/index.js';

export type Schema = typeof schema;
type AppDatabase = NodePgDatabase<Schema>;

/** The transaction handle that `db` forwards to. */
export type Transaction = Parameters<Parameters<AppDatabase['transaction']>[0]>[0];

/** Which tenant data a transaction may see (06 TN-05). */
export type Scope =
  | { kind: 'platform' }
  | { kind: 'organization'; organizationId: string }
  | { kind: 'environment'; organizationId: string; environmentId: string };

export type ActiveScope = Scope | { kind: 'cross_env'; reason: CrossEnvReason };

export type DatabaseConfig = {
  /** commerce_app: request and job work, RLS always applies. */
  appUrl: string;
  /** commerce_platform: only for runCrossEnv. Leave unset in services that never cross environments. */
  platformUrl?: string;
  /** Connections per pool. Default 10. */
  poolMax?: number;
  /** Shown in pg_stat_activity, e.g. "api" or "worker". */
  applicationName?: string;
};

type State = {
  appPool: pg.Pool;
  appDb: AppDatabase;
  platformPool: pg.Pool | undefined;
  platformDb: AppDatabase | undefined;
};

type Context = { tx: Transaction; scope: ActiveScope; afterCommit: Array<() => unknown> };

const storage = new AsyncLocalStorage<Context>();
let state: State | undefined;

function createPool(url: string, config: DatabaseConfig, role: string): pg.Pool {
  return new pg.Pool({
    connectionString: url,
    max: config.poolMax ?? 10,
    application_name: `${config.applicationName ?? 'commerce'}:${role}`,
  });
}

/** Opens the connection pools. Call once at process start, before any runInScope. */
export function configureDatabase(config: DatabaseConfig): void {
  if (state)
    throw new ScopeError('configureDatabase was already called; call closeDatabase first.');
  const appPool = createPool(config.appUrl, config, 'app');
  const platformPool =
    config.platformUrl === undefined
      ? undefined
      : createPool(config.platformUrl, config, 'platform');
  state = {
    appPool,
    appDb: drizzle(appPool, { schema }),
    platformPool,
    platformDb: platformPool && drizzle(platformPool, { schema }),
  };
}

/** Closes the pools. For shutdown hooks and tests. */
export async function closeDatabase(): Promise<void> {
  const current = state;
  state = undefined;
  if (!current) return;
  await Promise.all([current.appPool.end(), current.platformPool?.end()]);
}

function requireState(): State {
  if (!state)
    throw new ScopeError('Database is not configured; call configureDatabase at startup.');
  return state;
}

function validateScope(scope: Scope): void {
  const ids =
    scope.kind === 'platform'
      ? []
      : scope.kind === 'organization'
        ? [scope.organizationId]
        : [scope.organizationId, scope.environmentId];
  for (const id of ids) {
    if (!isUuid(id)) throw new ScopeError(`Scope ids must be raw UUIDs, got "${id}".`);
  }
}

/**
 * Runs `fn` inside one transaction on the commerce_app pool, scoped to one tenant (06 TN-05).
 * The settings are transaction-local (`set_config(…, true)`, same as SET LOCAL), so they are
 * safe behind a transaction-mode pooler. Inside `fn`, use the exported `db`.
 *
 * Keep slow outside calls (payment providers, email, HTTP) out of `fn` (TN-10).
 */
export async function runInScope<T>(scope: Scope, fn: () => Promise<T>): Promise<T> {
  const { appDb } = requireState();
  validateScope(scope);
  const active = storage.getStore();
  if (active && active.scope.kind !== 'cross_env') {
    throw new ScopeError(
      'runInScope called inside another scope. Finish the current transaction first; nested scopes are not allowed.',
    );
  }
  const organizationId = scope.kind === 'platform' ? '' : scope.organizationId;
  const environmentId = scope.kind === 'environment' ? scope.environmentId : '';
  const afterCommit: Array<() => unknown> = [];
  const result = await appDb.transaction(async (tx) => {
    await tx.execute(
      sql`select set_config('app.organization_id', ${organizationId}, true), set_config('app.environment_id', ${environmentId}, true)`,
    );
    return storage.run({ tx, scope, afterCommit }, fn);
  });
  await runAfterCommit(afterCommit);
  return result;
}

/**
 * Runs `fn` once the current transaction has committed, and never when it rolls back (TN-10:
 * email, HTTP and queue calls that must not describe state that was not saved). A failure of `fn`
 * is logged and does not fail the caller, whose work is already committed; `fn` retries or
 * reports itself if it must. Only valid inside `runInScope` or `runCrossEnv`.
 */
export function afterCommit(fn: () => unknown): void {
  const active = storage.getStore();
  if (!active) {
    throw new ScopeError('afterCommit was called outside runInScope or runCrossEnv.');
  }
  active.afterCommit.push(fn);
}

async function runAfterCommit(callbacks: Array<() => unknown>): Promise<void> {
  for (const callback of callbacks) {
    try {
      await callback();
    } catch (error) {
      console.error('afterCommit callback failed', error);
    }
  }
}

/**
 * Runs `fn` in one transaction on the commerce_platform pool (BYPASSRLS), for the work listed in
 * `CROSS_ENV_REASONS` only (06 TN-07). Process each environment's unit of work with `runInScope`.
 */
export async function runCrossEnv<T>(reason: CrossEnvReason, fn: () => Promise<T>): Promise<T> {
  const { platformDb } = requireState();
  if (!Object.hasOwn(CROSS_ENV_REASONS, reason)) {
    throw new ScopeError(
      `Unknown cross-environment reason "${reason}"; add it to CROSS_ENV_REASONS.`,
    );
  }
  if (!platformDb) {
    throw new ScopeError('runCrossEnv needs platformUrl in configureDatabase.');
  }
  if (storage.getStore()) {
    throw new ScopeError('runCrossEnv called inside a scope; start it from top-level job code.');
  }
  const afterCommit: Array<() => unknown> = [];
  const result = await platformDb.transaction((tx) =>
    storage.run({ tx, scope: { kind: 'cross_env', reason }, afterCommit }, fn),
  );
  await runAfterCommit(afterCommit);
  return result;
}

/**
 * Narrows the current platform-scope transaction to one organization, so that the rest of the
 * transaction reads and writes that organization's O tables (06 TN-05). For operations that act
 * on an organization chosen by the caller, after the caller's access to it was checked
 * (F02: `organization.create` on the organization it just inserted, `organization.get` after the
 * membership check). It never widens: platform → organization only, once.
 */
export async function narrowToOrganization(organizationId: string): Promise<void> {
  const context = storage.getStore();
  if (context?.scope.kind !== 'platform') {
    throw new ScopeError('narrowToOrganization is only allowed inside a platform scope.');
  }
  if (!isUuid(organizationId)) {
    throw new ScopeError(`Scope ids must be raw UUIDs, got "${organizationId}".`);
  }
  await context.tx.execute(sql`select set_config('app.organization_id', ${organizationId}, true)`);
  context.scope = { kind: 'organization', organizationId };
}

/** The scope of the current async context, or undefined outside one. */
export function currentScope(): ActiveScope | undefined {
  return storage.getStore()?.scope;
}

/**
 * The only database handle application code uses (06 TN-06). It forwards to the transaction of the
 * current scope and throws outside one.
 */
export const db = new Proxy<object>(Object.create(null) as object, {
  get(_target, prop) {
    // Introspection of the schema (Drizzle's `_`, symbols) is allowed outside a scope: adapters such
    // as Better Auth's read it when they are constructed. It gives no access to data.
    if (prop === '_' || typeof prop === 'symbol') {
      return Reflect.get(requireState().appDb, prop) as unknown;
    }
    const context = storage.getStore();
    if (!context) {
      throw new ScopeError(
        `db.${prop} was used outside runInScope or runCrossEnv. All database access runs in a scoped transaction (06 TN-05).`,
      );
    }
    const value = Reflect.get(context.tx, prop) as unknown;
    return typeof value === 'function'
      ? (value as (...args: unknown[]) => unknown).bind(context.tx)
      : value;
  },
}) as Transaction;
