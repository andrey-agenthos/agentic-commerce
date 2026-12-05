// Test helpers for any package that needs a real database (04 §7.4: Testcontainers, real RLS).
// Import from '@commerce/db/testing' in tests only; it needs '@testcontainers/postgresql' as a dev dependency.
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';

const PACKAGE_ROOT = new URL('../../', import.meta.url);
const ROLES_SQL = fileURLToPath(new URL('sql/dev-roles.sql', PACKAGE_ROOT));
const MIGRATIONS = fileURLToPath(new URL('migrations', PACKAGE_ROOT));

/** Same major version as Railway's app database. */
export const POSTGRES_IMAGE = 'postgres:17-alpine';

export type TestDatabase = {
  /** Superuser, for test fixtures that need it. */
  superuserUrl: string;
  /** commerce_owner: migrations, DDL in test fixtures. */
  ownerUrl: string;
  /** commerce_app: pass to configureDatabase. RLS applies. */
  appUrl: string;
  /** commerce_platform: BYPASSRLS, for runCrossEnv. */
  platformUrl: string;
  stop: () => Promise<void>;
};

/**
 * Starts Postgres in a container, creates the 06 §2.1 roles and applies every migration as
 * commerce_owner. Call once per test file in `beforeAll` (about 3–5 s) and `stop()` in `afterAll`.
 */
export async function startTestDatabase(): Promise<TestDatabase> {
  const container = await new PostgreSqlContainer(POSTGRES_IMAGE)
    .withDatabase('commerce')
    .withUsername('postgres')
    .withPassword('postgres')
    .start();
  const host = container.getHost();
  const port = container.getMappedPort(5432);
  const url = (role: string, password: string) =>
    `postgres://${role}:${password}@${host}:${String(port)}/commerce`;

  const superuserUrl = url('postgres', 'postgres');
  await withClient(superuserUrl, async (client) => {
    await client.query(await readFile(ROLES_SQL, 'utf8'));
  });

  const ownerUrl = url('commerce_owner', 'commerce_owner');
  await migrateDatabase(ownerUrl);

  return {
    superuserUrl,
    ownerUrl,
    appUrl: url('commerce_app', 'commerce_app'),
    platformUrl: url('commerce_platform', 'commerce_platform'),
    stop: async () => {
      await container.stop();
    },
  };
}

/** Applies all migrations in packages/db/migrations. `ownerUrl` must connect as commerce_owner. */
export async function migrateDatabase(ownerUrl: string): Promise<void> {
  const pool = new pg.Pool({ connectionString: ownerUrl, max: 1 });
  try {
    await migrate(drizzle(pool), { migrationsFolder: MIGRATIONS });
  } finally {
    await pool.end();
  }
}

/** Runs `fn` with one plain connection, e.g. as commerce_owner to create a fixture table. */
export async function withClient<T>(
  url: string,
  fn: (client: pg.Client) => Promise<T>,
): Promise<T> {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}

export type TenantIsolationViolation = { table: string; problem: string };

type CatalogRow = {
  table_name: string;
  rls_enabled: boolean;
  has_env_not_null: boolean;
  policy_count: number;
  using_expr: string | null;
  check_expr: string | null;
};

/**
 * The TN-04 catalog check: every table in `public` with an `environment_id` or `organization_id`
 * column must have RLS enabled and exactly one policy, `tenant_isolation`, on the right setting in
 * both USING and WITH CHECK. A table with `environment_id NOT NULL` is an E table; otherwise O.
 * A nullable `organization_id` (such as `security_event`'s, a G table that only mentions an organization)
 * does not make a table tenant data. Partitions are checked too, because querying a partition
 * directly skips the parent's policies.
 */
export async function findTenantIsolationViolations(
  client: pg.Client,
): Promise<TenantIsolationViolation[]> {
  const { rows } = await client.query<CatalogRow>(`
    SELECT c.relname AS table_name,
           c.relrowsecurity AS rls_enabled,
           bool_or(a.attname = 'environment_id' AND a.attnotnull) AS has_env_not_null,
           (SELECT count(*)::int FROM pg_policy p WHERE p.polrelid = c.oid) AS policy_count,
           (SELECT pg_get_expr(p.polqual, p.polrelid) FROM pg_policy p
             WHERE p.polrelid = c.oid AND p.polname = 'tenant_isolation') AS using_expr,
           (SELECT pg_get_expr(p.polwithcheck, p.polrelid) FROM pg_policy p
             WHERE p.polrelid = c.oid AND p.polname = 'tenant_isolation') AS check_expr
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
     WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
     GROUP BY c.oid, c.relname, c.relrowsecurity
    HAVING bool_or(a.attname IN ('environment_id', 'organization_id') AND a.attnotnull)
     ORDER BY c.relname`);

  const violations: TenantIsolationViolation[] = [];
  for (const row of rows) {
    const [column, setting] = row.has_env_not_null
      ? ['environment_id', 'app.environment_id']
      : ['organization_id', 'app.organization_id'];
    const fail = (problem: string) => violations.push({ table: row.table_name, problem });
    if (!row.rls_enabled) fail('row level security is not enabled');
    if (row.policy_count !== 1)
      fail(`expected exactly 1 policy, found ${String(row.policy_count)}`);
    for (const [label, expr] of [
      ['USING', row.using_expr],
      ['WITH CHECK', row.check_expr],
    ] as const) {
      if (expr === null) {
        fail(`policy tenant_isolation has no ${label} clause`);
      } else if (!expr.includes(`${column} =`) || !expr.includes(`'${setting}'`)) {
        fail(
          `policy tenant_isolation ${label} does not compare ${column} with ${setting}: ${expr}`,
        );
      }
    }
  }
  return violations;
}
