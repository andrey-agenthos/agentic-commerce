import { currentScope, db, runInScope, sql } from '@commerce/db';
import type {
  EnvironmentKind,
  EnvironmentResolver,
  EnvironmentStatus,
  ResolvedEnvironment,
} from '../gateway/ports.js';

type Row = {
  id: string;
  organization_id: string;
  store_id: string;
  type: EnvironmentKind;
  status: EnvironmentStatus;
};

function resolved(row: Row | undefined): ResolvedEnvironment | null {
  if (!row || row.status === 'deleted') return null;
  return {
    id: row.id,
    organizationId: row.organization_id,
    storeId: row.store_id,
    kind: row.type,
    status: row.status,
  };
}

/** Scope-establishing lookups run in a platform scope of their own, unless a caller already has one. */
function lookup<T>(fn: () => Promise<T>): Promise<T> {
  return currentScope() === undefined ? runInScope({ kind: 'platform' }, fn) : fn();
}

/**
 * F02.13: finds the environment of a request before any scope exists (06 TN-08/TN-09), through the
 * `scope_resolution` functions. The API host of an environment is `{slug}.{region}.api.{platform}`
 * (F02 §5.9); the previous slug keeps serving for 30 days after a rename (BR-F02-54).
 */
export class DatabaseEnvironmentResolver implements EnvironmentResolver {
  readonly #hostPattern: RegExp;

  constructor(platformDomain: string) {
    const domain = platformDomain.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    this.#hostPattern = new RegExp(`^([a-z0-9-]+)\\.([a-z0-9-]+)\\.api\\.${domain}$`);
  }

  async byHost(hostname: string): Promise<ResolvedEnvironment | null> {
    const match = this.#hostPattern.exec(hostname.toLowerCase());
    if (!match) return null;
    const [, slug, region] = match;
    const found = await lookup(() =>
      db.execute<Row>(sql`select * from scope_resolution.environment_by_host(${slug}, ${region})`),
    );
    return resolved(found.rows[0]);
  }

  async byId(environmentId: string): Promise<ResolvedEnvironment | null> {
    const found = await lookup(() =>
      db.execute<Row>(
        sql`select * from scope_resolution.environment_by_id(${environmentId}::uuid)`,
      ),
    );
    return resolved(found.rows[0]);
  }
}
