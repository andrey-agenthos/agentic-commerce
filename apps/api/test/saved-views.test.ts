import { encodePublicId } from '@commerce/contracts';
import { closeDatabase, configureDatabase, db, newId, runInScope, schema } from '@commerce/db';
import { startTestDatabase, type TestDatabase } from '@commerce/db/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { NoopAuditWriter } from '../src/audit/ports.js';
import type { OperationContext } from '../src/gateway/handlers.js';
import type { ResolvedEnvironment } from '../src/gateway/ports.js';
import { savedViewsHandlers } from '../src/saved-views/saved-views.handlers.js';

const orgId = newId();
const storeId = newId();
const env: ResolvedEnvironment = {
  id: newId(),
  organizationId: orgId,
  storeId,
  kind: 'production',
  status: 'active',
};
let database: TestDatabase;

const inEnvironment = <T>(fn: () => Promise<T>) =>
  runInScope({ kind: 'environment', organizationId: orgId, environmentId: env.id }, fn);
const ctx = (userId: string, permissions: string[]) =>
  ({
    environment: env,
    principal: { actor: { type: 'user', id: userId }, permissions: new Set(permissions) },
    requestId: 'req_svw',
    request: { ip: '203.0.113.9', userAgent: null },
  }) as unknown as OperationContext;
const failure = async (run: () => Promise<unknown>) =>
  run().then(
    () => null,
    (error: unknown) => (error as { items: { code: string; field?: string }[] }).items[0],
  );

const h = savedViewsHandlers({ audit: new NoopAuditWriter() });
const READ = ['orders:read', 'dashboard:read'];
const MANAGE = [...READ, 'dashboard:manage_shared_views'];
const definition = {
  filter: { status: ['unfulfilled'] },
  search: '',
  sort: [{ field: 'created_at', direction: 'asc' as const }],
  columns: [],
};

let ana: string;
let ben: string;
let orderManagers: string;

async function seedUser(email: string): Promise<string> {
  const id = newId();
  await runInScope({ kind: 'platform' }, () =>
    db.insert(schema.userAccount).values({ id, email, status: 'active' }),
  );
  return id;
}

beforeAll(async () => {
  database = await startTestDatabase();
  configureDatabase({ appUrl: database.appUrl, platformUrl: database.platformUrl });
  await runInScope({ kind: 'platform' }, () =>
    db.insert(schema.organization).values({
      id: orgId,
      name: 'Org',
      slug: 'views-org',
      primary_email: 'o@example.com',
      default_region_code: 'eu-central',
      home_region_code: 'eu-central',
    }),
  );
  await runInScope({ kind: 'organization', organizationId: orgId }, async () => {
    await db.insert(schema.store).values({
      id: storeId,
      organization_id: orgId,
      name: 'Shop',
      slug: 'shop',
      default_region_code: 'eu-central',
    });
    await db.insert(schema.environment).values({
      id: env.id,
      organization_id: orgId,
      store_id: storeId,
      name: 'Production',
      slug: 'production',
      type: 'production',
      region_code: 'eu-central',
      platform_version: '1.0.0',
    });
  });
  ana = await seedUser('ana@example.com');
  ben = await seedUser('ben@example.com');
  orderManagers = newId();
  await runInScope({ kind: 'organization', organizationId: orgId }, async () => {
    await db.insert(schema.role).values({
      id: orderManagers,
      organization_id: orgId,
      level: 'store',
      name: 'Order manager',
    });
    const members = await db
      .insert(schema.organizationMember)
      .values(
        [ana, ben].map((user) => ({
          organization_id: orgId,
          user_account_id: user,
          source: 'invitation' as const,
        })),
      )
      .returning();
    // Only Ben holds the Order manager role.
    const benMember = members.find((member) => member.user_account_id === ben);
    await db.insert(schema.roleAssignment).values({
      organization_id: orgId,
      member_id: benMember?.id as string,
      role_id: orderManagers,
      scope_type: 'organization',
    });
  });
});

afterAll(async () => {
  await closeDatabase().catch(() => undefined);
  await database.stop();
});

describe('saved views (F25.5)', () => {
  it('creates a private view only the owner sees', async () => {
    const created = await inEnvironment(() =>
      h.create(
        { resource_key: 'orders', visibility: 'private', name: 'My open', definition },
        ctx(ana, READ),
      ),
    );
    expect(created).toMatchObject({
      name: 'My open',
      can_edit: true,
      owner_user_id: encodePublicId('usr', ana),
    });
    const mine = await inEnvironment(() =>
      h.list({ resource_key: 'orders', include_system: true }, ctx(ana, READ)),
    );
    expect(mine.items.map((view) => view.name)).toEqual(['My open']);
    const theirs = await inEnvironment(() =>
      h.list({ resource_key: 'orders', include_system: true }, ctx(ben, READ)),
    );
    expect(theirs.items).toEqual([]);
    expect(
      await failure(() => inEnvironment(() => h.get({ id: created.id }, ctx(ben, READ)))),
    ).toMatchObject({
      code: 'NOT_FOUND',
    });
  });

  it('needs the list permission and rejects a duplicate name', async () => {
    expect(
      await failure(() =>
        inEnvironment(() =>
          h.list({ resource_key: 'products', include_system: true }, ctx(ana, READ)),
        ),
      ),
    ).toMatchObject({ code: 'PERMISSION_DENIED' });
    expect(
      await failure(() =>
        inEnvironment(() =>
          h.create(
            { resource_key: 'orders', visibility: 'private', name: 'my OPEN', definition },
            ctx(ana, READ),
          ),
        ),
      ),
    ).toMatchObject({ code: 'UNIQUE', field: 'name' });
  });

  it('refuses a shared view without dashboard:manage_shared_views (AC-F25-09)', async () => {
    expect(
      await failure(() =>
        inEnvironment(() =>
          h.create(
            { resource_key: 'orders', visibility: 'shared', name: 'Team', definition },
            ctx(ana, READ),
          ),
        ),
      ),
    ).toMatchObject({ code: 'PERMISSION_DENIED' });
  });

  it('shows a view shared with a role only to its members (AC-F25-08)', async () => {
    await inEnvironment(() =>
      h.create(
        {
          resource_key: 'orders',
          visibility: 'shared',
          name: 'Unfulfilled',
          shared_role_ids: [encodePublicId('rol', orderManagers)],
          definition,
        },
        ctx(ana, MANAGE),
      ),
    );
    const forBen = await inEnvironment(() =>
      h.list({ resource_key: 'orders', include_system: true }, ctx(ben, READ)),
    );
    expect(forBen.items.map((view) => view.name)).toEqual(['Unfulfilled']);
    expect(forBen.items[0]?.can_edit).toBe(false);
    const forOther = await inEnvironment(() =>
      h.list({ resource_key: 'orders', include_system: true }, ctx(newId(), READ)),
    );
    expect(forOther.items).toEqual([]);
  });

  it('updates with expected_version and reports a stale one', async () => {
    const view = (
      await inEnvironment(() =>
        h.list({ resource_key: 'orders', include_system: true }, ctx(ana, READ)),
      )
    ).items.find((item) => item.name === 'My open');
    const updated = await inEnvironment(() =>
      h.update(
        { id: view?.id as string, name: 'Renamed', expected_version: view?.version },
        ctx(ana, READ),
      ),
    );
    expect(updated).toMatchObject({ name: 'Renamed', version: (view?.version ?? 0) + 1 });
    expect(
      await failure(() =>
        inEnvironment(() =>
          h.update(
            { id: view?.id as string, name: 'Again', expected_version: view?.version },
            ctx(ana, READ),
          ),
        ),
      ),
    ).toMatchObject({ code: 'CONFLICT' });
  });

  it('sets a default view, duplicates and deletes', async () => {
    const view = (
      await inEnvironment(() =>
        h.list({ resource_key: 'orders', include_system: true }, ctx(ana, READ)),
      )
    ).items.find((item) => item.name === 'Renamed');
    await inEnvironment(() =>
      h.setDefault({ resource_key: 'orders', id: view?.id ?? null }, ctx(ana, READ)),
    );
    const listed = await inEnvironment(() =>
      h.list({ resource_key: 'orders', include_system: true }, ctx(ana, READ)),
    );
    expect(listed.default_view_id).toBe(view?.id);
    const copy = await inEnvironment(() =>
      h.duplicate({ id: view?.id as string, name: 'Copy', visibility: 'private' }, ctx(ana, READ)),
    );
    expect(copy.definition.filter).toEqual({ status: ['unfulfilled'] });
    await inEnvironment(() => h.remove({ id: copy.id }, ctx(ana, READ)));
    expect(
      await failure(() => inEnvironment(() => h.get({ id: copy.id }, ctx(ana, READ)))),
    ).toMatchObject({
      code: 'NOT_FOUND',
    });
  });

  it('keeps system views immutable', async () => {
    const id = newId();
    await inEnvironment(() =>
      db.insert(schema.savedView).values({
        id,
        environment_id: env.id,
        resource_key: 'orders',
        name: 'All',
        visibility: 'shared',
        is_system: true,
        definition,
      }),
    );
    const publicId = encodePublicId('svw', id);
    expect(
      await failure(() => inEnvironment(() => h.remove({ id: publicId }, ctx(ana, MANAGE)))),
    ).toMatchObject({
      code: 'SYSTEM_VIEW_IMMUTABLE',
    });
    const shown = await inEnvironment(() =>
      h.list({ resource_key: 'orders', include_system: false }, ctx(ana, READ)),
    );
    expect(shown.items.some((view) => view.is_system)).toBe(false);
  });
});

describe('user preferences (F25.5)', () => {
  it('returns catalog defaults, stores validated values and resets', async () => {
    const before = await inEnvironment(() =>
      h.preferenceGet({ keys: ['nav.pinned'] }, ctx(ana, READ)),
    );
    expect(before).toEqual({ values: { 'nav.pinned': [] }, defaults: ['nav.pinned'] });
    const pinned = [{ type: 'route' as const, ref: '/orders', label: 'Orders' }];
    await inEnvironment(() =>
      h.preferenceSet({ items: [{ key: 'nav.pinned', value: pinned }] }, ctx(ana, READ)),
    );
    const after = await inEnvironment(() =>
      h.preferenceGet({ keys: ['nav.pinned', 'lists.*'] }, ctx(ana, READ)),
    );
    expect(after.values['nav.pinned']).toEqual(pinned);
    // Another person's preferences are their own.
    const other = await inEnvironment(() =>
      h.preferenceGet({ keys: ['nav.pinned'] }, ctx(ben, READ)),
    );
    expect(other.values['nav.pinned']).toEqual([]);
    await inEnvironment(() => h.preferenceDelete({ keys: ['nav.pinned'] }, ctx(ana, READ)));
    const reset = await inEnvironment(() =>
      h.preferenceGet({ keys: ['nav.pinned'] }, ctx(ana, READ)),
    );
    expect(reset.defaults).toEqual(['nav.pinned']);
  });

  it('rejects unknown keys, other scopes and values off schema', async () => {
    const set = (key: string, value: unknown) =>
      failure(() =>
        inEnvironment(() => h.preferenceSet({ items: [{ key, value }] }, ctx(ana, READ))),
      );
    expect(await set('nope.nothing', 1)).toMatchObject({ code: 'PREFERENCE_KEY_UNKNOWN' });
    expect(await set('ui.theme', 'dark')).toMatchObject({ code: 'PREFERENCE_SCOPE_INVALID' });
    expect(await set('nav.pinned', 'x')).toMatchObject({ code: 'INVALID', field: 'items.0.value' });
    expect(
      await set(
        'search.recent_queries',
        Array.from({ length: 11 }, () => 'q'),
      ),
    ).toMatchObject({
      code: 'INVALID',
    });
  });

  it('keeps the recent items most recent first and capped', async () => {
    for (let n = 0; n < 22; n += 1) {
      await inEnvironment(() =>
        h.recordVisit(
          {
            entity_type: 'order',
            entity_id: `ord_${String(n % 21)}`,
            label: `Order ${String(n)}`,
            route: `/orders/${String(n)}`,
          },
          ctx(ana, READ),
        ),
      );
    }
    const { values } = await inEnvironment(() =>
      h.preferenceGet({ keys: ['nav.recent'] }, ctx(ana, READ)),
    );
    const recent = values['nav.recent'] as { entity_id: string }[];
    expect(recent).toHaveLength(20);
    expect(recent[0]?.entity_id).toBe('ord_0');
    expect(new Set(recent.map((item) => item.entity_id)).size).toBe(20);
  });
});
