import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeDatabase, configureDatabase, db, runInScope, schema } from '../src/index.js';
import {
  findTenantIsolationViolations,
  startTestDatabase,
  withClient,
  type TestDatabase,
} from '../src/testing/index.js';

let database: TestDatabase;
const platform = <T>(fn: () => Promise<T>) => runInScope({ kind: 'platform' }, fn);

beforeAll(async () => {
  database = await startTestDatabase();
  configureDatabase({ appUrl: database.appUrl, platformUrl: database.platformUrl });
});
afterAll(async () => {
  await closeDatabase();
  await database.stop();
});

/** Drizzle wraps driver errors ("Failed query"); the constraint name is in the cause. */
async function expectDbError(promise: Promise<unknown>, pattern: RegExp): Promise<void> {
  const error = await promise.then(
    () => undefined,
    (e: unknown) => e as Error,
  );
  expect(error, 'expected the statement to fail').toBeDefined();
  const text = `${error?.message ?? ''} ${(error?.cause as Error | undefined)?.message ?? ''}`;
  expect(text).toMatch(pattern);
}

async function createUser(): Promise<string> {
  const id = randomUUID();
  await withClient(database.superuserUrl, (c) =>
    c.query(
      `insert into user_account (id, email, full_name, status) values ($1, $2, 'Test', 'active')`,
      [id, `${id}@example.com`],
    ),
  );
  return id;
}

async function createOrg(slug: string) {
  const id = randomUUID();
  await platform(() =>
    db.insert(schema.organization).values({
      id,
      name: `Org ${slug}`,
      slug,
      primary_email: `${slug}@example.com`,
      default_region_code: 'eu-central',
      home_region_code: 'eu-central',
    }),
  );
  return id;
}

const envValues = (organizationId: string, storeId: string, slug: string, type = 'production') =>
  ({
    organization_id: organizationId,
    store_id: storeId,
    name: `Env ${slug}`,
    slug,
    type,
    region_code: 'eu-central',
    platform_version: '1.0.0',
  }) as typeof schema.environment.$inferInsert;

describe('F02.1 seeds', () => {
  it('seeds the six regions with DR pairs inside one jurisdiction', async () => {
    const rows = await platform(() => db.select().from(schema.region));
    expect(rows.map((r) => r.code).sort()).toEqual(
      ['ap-southeast', 'eu-central', 'eu-west', 'uk-south', 'us-east', 'us-west'].sort(),
    );
    const byCode = new Map(rows.map((r) => [r.code, r]));
    expect(
      rows
        .filter((r) => r.is_standard)
        .map((r) => r.code)
        .sort(),
    ).toEqual(['eu-central', 'us-east']);
    for (const r of rows.filter((x) => x.dr_region_code)) {
      expect(byCode.get(r.dr_region_code as string)?.jurisdiction).toBe(r.jurisdiction);
    }
  });

  it('seeds an available stable platform release', async () => {
    const rows = await platform(() => db.select().from(schema.platformRelease));
    expect(rows).toEqual([
      expect.objectContaining({ version: '1.0.0', status: 'available', channel: 'stable' }),
    ]);
  });
});

describe('F02.1 tables', () => {
  it('passes the TN-04 catalog check for the new O tables', async () => {
    const violations = await withClient(database.ownerUrl, findTenantIsolationViolations);
    expect(violations).toEqual([]);
    const tables = await withClient(database.ownerUrl, (c) =>
      c.query<{ relname: string }>(
        `select relname from pg_class where relrowsecurity and relname in ('organization_member','store','environment')`,
      ),
    );
    expect(tables.rows).toHaveLength(3);
  });

  it('isolates member, store and environment rows by organization', async () => {
    const userA = await createUser();
    const orgA = await createOrg('iso-a');
    const orgB = await createOrg('iso-b');
    const storeId = randomUUID();
    await runInScope({ kind: 'organization', organizationId: orgA }, async () => {
      await db.insert(schema.organizationMember).values({
        organization_id: orgA,
        user_account_id: userA,
        source: 'owner_bootstrap',
      });
      await db.insert(schema.store).values({
        id: storeId,
        organization_id: orgA,
        name: 'Shop',
        slug: 'shop',
        default_region_code: 'eu-central',
      });
      await db.insert(schema.environment).values(envValues(orgA, storeId, 'iso-a-prod'));
    });
    const count = (table: 'organization_member' | 'store' | 'environment') =>
      db
        .execute<{ n: number }>(sql`select count(*)::int as n from ${sql.identifier(table)}`)
        .then((r) => r.rows[0]?.n);
    await runInScope({ kind: 'organization', organizationId: orgB }, async () => {
      expect(await count('organization_member')).toBe(0);
      expect(await count('store')).toBe(0);
      expect(await count('environment')).toBe(0);
    });
    await expectDbError(
      runInScope({ kind: 'organization', organizationId: orgB }, () =>
        db.insert(schema.store).values({
          organization_id: orgA,
          name: 'Evil',
          slug: 'evil',
          default_region_code: 'eu-central',
        }),
      ),
      /row-level security/,
    );
    await runInScope({ kind: 'organization', organizationId: orgA }, async () => {
      expect(await count('store')).toBe(1);
      expect(await count('environment')).toBe(1);
    });
    await runInScope({ kind: 'platform' }, async () => {
      expect(await count('store')).toBe(0);
    });
  });

  it('allows exactly one non-deleted production environment per store', async () => {
    const org = await createOrg('prod-one');
    const storeId = randomUUID();
    await runInScope({ kind: 'organization', organizationId: org }, async () => {
      await db.insert(schema.store).values({
        id: storeId,
        organization_id: org,
        name: 'Shop',
        slug: 'shop',
        default_region_code: 'eu-central',
      });
      await db.insert(schema.environment).values(envValues(org, storeId, 'prod-one-a'));
      await db.insert(schema.environment).values({
        ...envValues(org, storeId, 'prod-one-s', 'staging'),
        name: 'Staging',
      });
    });
    await expectDbError(
      runInScope({ kind: 'organization', organizationId: org }, () =>
        db.insert(schema.environment).values({
          ...envValues(org, storeId, 'prod-one-b'),
          name: 'Second production',
        }),
      ),
      /ux_environment_production/,
    );
    // A deleted production environment no longer counts.
    await runInScope({ kind: 'organization', organizationId: org }, async () => {
      await db.execute(sql`update environment set status = 'deleted' where slug = 'prod-one-a'`);
      await db.insert(schema.environment).values({
        ...envValues(org, storeId, 'prod-one-c'),
        name: 'New production',
      });
    });
  });

  it('keeps slugs unique among non-deleted rows and rejects malformed ones', async () => {
    await createOrg('uniq-org');
    await expectDbError(createOrg('uniq-org'), /ux_organization_slug/);
    await expectDbError(createOrg('Bad Slug'), /organization_slug_format/);
    await expectDbError(createOrg('ab'), /organization_slug_format/);
    await platform(() =>
      db.execute(sql`update organization set status = 'deleted' where slug = 'uniq-org'`),
    );
    await createOrg('uniq-org');
  });

  it('enforces enum and range checks and the region/version foreign keys', async () => {
    const org = await createOrg('checks-org');
    const storeId = randomUUID();
    const inOrg = <T>(fn: () => Promise<T>) =>
      runInScope({ kind: 'organization', organizationId: org }, fn);
    await inOrg(() =>
      db.insert(schema.store).values({
        id: storeId,
        organization_id: org,
        name: 'Shop',
        slug: 'shop',
        default_region_code: 'eu-central',
      }),
    );
    await expectDbError(
      inOrg(() =>
        db
          .insert(schema.environment)
          .values({ ...envValues(org, storeId, 'chk-env'), type: 'prod' as never }),
      ),
      /environment_type_enum/,
    );
    await expectDbError(
      inOrg(() =>
        db
          .insert(schema.environment)
          .values({ ...envValues(org, storeId, 'chk-env'), region_code: 'mars-1' }),
      ),
      /region_code_region_code_fk/,
    );
    await expectDbError(
      inOrg(() =>
        db
          .insert(schema.environment)
          .values({ ...envValues(org, storeId, 'chk-env'), platform_version: '9.9.9' }),
      ),
      /platform_version_platform_release_version_fk/,
    );
    await expectDbError(
      inOrg(() =>
        db.insert(schema.environment).values({
          ...envValues(org, storeId, 'chk-env'),
          maintenance_window: {
            day_of_week: 'sun',
            start_time_utc: '02:10',
            duration_minutes: 120,
          },
        }),
      ),
      /environment_maintenance_window_shape/,
    );
  });

  it('lets a store point at its production environment in one transaction (deferred FK)', async () => {
    const org = await createOrg('deferred-org');
    const storeId = randomUUID();
    const envId = randomUUID();
    await runInScope({ kind: 'organization', organizationId: org }, async () => {
      await db.execute(sql`set constraints all deferred`);
      await db.insert(schema.store).values({
        id: storeId,
        organization_id: org,
        name: 'Shop',
        slug: 'shop',
        default_region_code: 'eu-central',
        production_environment_id: envId,
      });
      await db
        .insert(schema.environment)
        .values({ ...envValues(org, storeId, 'deferred-prod'), id: envId });
    });
    await expectDbError(
      runInScope({ kind: 'organization', organizationId: org }, () =>
        db.insert(schema.store).values({
          organization_id: org,
          name: 'Dangling',
          slug: 'dangling',
          default_region_code: 'eu-central',
          production_environment_id: randomUUID(),
        }),
      ),
      /production_environment_id/,
    );
  });
});
