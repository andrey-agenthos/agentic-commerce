// Test helpers for any package that needs a real database (04 §7.4: Testcontainers, real RLS).
// Import from '@commerce/db/testing' in tests only; it needs '@testcontainers/postgresql' as a dev dependency.
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';
import { closeDatabase } from '../client.js';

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

/** Superuser URL of the server started by `global-setup.ts`; Vitest workers inherit it. */
export const TEST_SERVER_ENV = 'COMMERCE_TEST_DATABASE_SERVER';

/** Created by dev-roles.sql and migrated once per run; every test database is a copy of it. */
const TEMPLATE_DATABASE = 'commerce';

/** SQLSTATE: the file left a connection open. */
const OBJECT_IN_USE = '55006';

export type TestDatabaseServer = { superuserUrl: string; stop: () => Promise<void> };

/**
 * Starts Postgres in a container, creates the 06 §2.1 roles and applies every migration as
 * commerce_owner to the template database. The data directory is in memory and nothing is synced
 * to disk: the server never outlives the test run.
 */
export async function startTestDatabaseServer(): Promise<TestDatabaseServer> {
  const container = await new PostgreSqlContainer(POSTGRES_IMAGE)
    .withDatabase(TEMPLATE_DATABASE)
    .withUsername('postgres')
    .withPassword('postgres')
    .withTmpFs({ '/var/lib/postgresql/data': 'rw' })
    .withCommand([
      'postgres',
      ...[
        'fsync=off',
        'synchronous_commit=off',
        'full_page_writes=off',
        'max_connections=500',
      ].flatMap((setting) => ['-c', setting]),
    ])
    .start();
  const superuserUrl = `postgres://postgres:postgres@${container.getHost()}:${String(container.getMappedPort(5432))}/${TEMPLATE_DATABASE}`;

  await withClient(superuserUrl, async (client) => {
    await client.query(await readFile(ROLES_SQL, 'utf8'));
  });
  await migrateDatabase(roleUrl(superuserUrl, 'commerce_owner', TEMPLATE_DATABASE));

  return {
    superuserUrl,
    stop: async () => {
      await container.stop();
    },
  };
}

/**
 * Creates a migrated database that belongs to the calling test file alone. Call once per test file
 * in `beforeAll` and `stop()` in `afterAll`. With `global-setup.ts` in the package's Vitest config
 * it is a copy on the run's shared server; without it the file starts a server of its own.
 */
export async function startTestDatabase(): Promise<TestDatabase> {
  // Files that share a worker's modules share its pools: a file that failed before its own
  // closeDatabase() must not fail the next one.
  await closeDatabase();
  const sharedUrl = process.env[TEST_SERVER_ENV];
  const ownServer = sharedUrl === undefined ? await startTestDatabaseServer() : undefined;
  const serverUrl = ownServer?.superuserUrl ?? sharedUrl ?? '';
  // Never the template: a session there would block every other copy.
  const maintenanceUrl = roleUrl(serverUrl, 'postgres', 'postgres');

  const database = `commerce_test_${randomUUID().replaceAll('-', '')}`;
  await withClient(maintenanceUrl, (client) =>
    client.query(
      `CREATE DATABASE ${database} TEMPLATE ${TEMPLATE_DATABASE} OWNER commerce_owner STRATEGY file_copy`,
    ),
  );

  return {
    superuserUrl: roleUrl(serverUrl, 'postgres', database),
    ownerUrl: roleUrl(serverUrl, 'commerce_owner', database),
    appUrl: roleUrl(serverUrl, 'commerce_app', database),
    platformUrl: roleUrl(serverUrl, 'commerce_platform', database),
    stop: async () => {
      if (ownServer !== undefined) {
        await ownServer.stop();
        return;
      }
      await withClient(maintenanceUrl, async (client) => {
        try {
          // Waits up to 5 s for closing connections, so a pool that is still ending is not cut off.
          await client.query(`DROP DATABASE ${database}`);
        } catch (error) {
          if ((error as { code?: string }).code !== OBJECT_IN_USE) throw error;
          await client.query(`DROP DATABASE ${database} WITH (FORCE)`);
        }
      });
    },
  };
}

/** Test passwords equal role names (dev-roles.sql). */
function roleUrl(serverUrl: string, role: string, database: string): string {
  const url = new URL(serverUrl);
  url.username = role;
  url.password = role;
  url.pathname = `/${database}`;
  return url.toString();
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
