import { SYSTEM_HOME_LAYOUTS, encodePublicId, widgetsOverlap } from '@commerce/contracts';
import { closeDatabase, configureDatabase, db, newId, runInScope, schema } from '@commerce/db';
import { startTestDatabase, type TestDatabase } from '@commerce/db/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { RecordingAuditWriter } from '../src/audit/ports.js';
import { dashboardLayoutsHandlers } from '../src/dashboard-layouts/dashboard-layouts.handlers.js';
import type { OperationContext } from '../src/gateway/handlers.js';
import type { ResolvedEnvironment } from '../src/gateway/ports.js';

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
    requestId: 'req_lay',
    request: { ip: '203.0.113.9', userAgent: null },
  }) as unknown as OperationContext;
const failure = async (run: () => Promise<unknown>) =>
  run().then(
    () => null,
    (error: unknown) => (error as { items: { code: string; field?: string }[] }).items[0],
  );

const audit = new RecordingAuditWriter();
const h = dashboardLayoutsHandlers({ audit });
const READ = ['dashboard:read', 'orders:read'];
const MANAGE = [...READ, 'dashboard:manage_layouts'];
const HOME = { layout_key: 'home' as const };
const card = (widget_key: string, x: number, y: number, w = 4, h = 2, config = {}) => ({
  instance_id: `${widget_key}-${String(x)}-${String(y)}`,
  widget_key,
  x,
  y,
  w,
  h,
  config,
});
const keys = (layout: { widgets: { widget_key: string }[] }) =>
  layout.widgets.map((widget) => widget.widget_key);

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
      slug: 'layouts-org',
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

describe('home layouts (F25.10)', () => {
  it('has built-in layouts that keep to the rules of the grid', async () => {
    for (const layout of Object.values(SYSTEM_HOME_LAYOUTS)) {
      const saved = await inEnvironment(() =>
        h.saveMine({ ...HOME, widgets: [...layout] }, ctx(ana, READ)),
      );
      expect(saved.widgets).toHaveLength(layout.length);
    }
    await inEnvironment(() => h.resetMine(HOME, ctx(ana, READ)));
  });

  it('starts with the built-in layout and marks what the caller may not see (AC-F25-17)', async () => {
    const layout = await inEnvironment(() => h.get(HOME, ctx(ana, READ)));
    expect(layout).toMatchObject({ resolved_from: 'system', role: null, version: null });
    const visible = Object.fromEntries(layout.widgets.map((w) => [w.widget_key, w.visible]));
    expect(visible).toMatchObject({
      orders_to_fulfill: true,
      quick_actions: true,
      low_stock: false,
      reviews_pending: false,
    });
  });

  it('resolves own, role, environment and built-in layouts in that order (AC-F25-15)', async () => {
    const save = (scope: 'role' | 'environment_default', key: string) =>
      inEnvironment(() =>
        h.saveShared(
          {
            ...HOME,
            scope,
            ...(scope === 'role' ? { role_id: encodePublicId('rol', orderManagers) } : {}),
            widgets: [card(key, 0, 0)],
          },
          ctx(ana, MANAGE),
        ),
      );
    await save('environment_default', 'quick_actions');
    await save('role', 'orders_to_fulfill');

    const forAna = await inEnvironment(() => h.get(HOME, ctx(ana, READ)));
    expect(forAna.resolved_from).toBe('environment_default');
    expect(keys(forAna)).toEqual(['quick_actions']);
    const forBen = await inEnvironment(() => h.get(HOME, ctx(ben, READ)));
    expect(forBen).toMatchObject({ resolved_from: 'role', role: { name: 'Order manager' } });
    expect(keys(forBen)).toEqual(['orders_to_fulfill']);

    const mine = await inEnvironment(() =>
      h.saveMine({ ...HOME, widgets: [card('delivery_exceptions', 0, 0)] }, ctx(ben, READ)),
    );
    expect(mine).toMatchObject({ resolved_from: 'user', version: 1 });
    const again = await inEnvironment(() =>
      h.saveMine({ ...HOME, widgets: [card('delivery_exceptions', 4, 0)] }, ctx(ben, READ)),
    );
    expect(again).toMatchObject({ version: 2, widgets: [{ x: 4 }] });
    expect((await inEnvironment(() => h.get(HOME, ctx(ben, READ)))).resolved_from).toBe('user');
    expect((await inEnvironment(() => h.get(HOME, ctx(ana, READ)))).resolved_from).toBe(
      'environment_default',
    );
    expect((await inEnvironment(() => h.resetMine(HOME, ctx(ben, READ)))).resolved_from).toBe(
      'role',
    );
  });

  it('lists, guards and deletes the shared layouts, and audits them', async () => {
    const context = ctx(ana, MANAGE);
    const shared = await inEnvironment(() => h.listShared(HOME, context));
    expect(shared.roles.map((role) => role.name)).toContain('Order manager');
    expect(shared.items.map((item) => [item.scope, item.role?.name]).sort()).toEqual([
      ['environment_default', undefined],
      ['role', 'Order manager'],
    ]);
    const target = { ...HOME, scope: 'environment_default' as const };
    const save = (expected_version: number) =>
      inEnvironment(() => h.saveShared({ ...target, widgets: [], expected_version }, context));
    expect((await save(1)).version).toBe(2);
    expect(await failure(() => save(1))).toMatchObject({ code: 'CONFLICT' });
    await inEnvironment(() => h.deleteShared(target, context));
    expect(await failure(() => inEnvironment(() => h.deleteShared(target, context)))).toMatchObject(
      { code: 'NOT_FOUND' },
    );
    expect(audit.entries.map((entry) => entry.action)).toEqual([
      'create',
      'create',
      'update',
      'delete',
    ]);
    expect(
      await failure(() =>
        inEnvironment(() =>
          h.saveShared({ ...HOME, scope: 'role', role_id: 'rol_nope', widgets: [] }, context),
        ),
      ),
    ).toMatchObject({ code: 'INVALID_REFERENCE', field: 'role_id' });
  });

  it('refuses unknown, badly sized, misconfigured and overlapping widgets (AC-F25-16)', async () => {
    const code = async (...widgets: ReturnType<typeof card>[]) =>
      failure(() => inEnvironment(() => h.saveMine({ ...HOME, widgets }, ctx(ana, READ))));
    expect(widgetsOverlap(card('a', 0, 0), card('b', 4, 0))).toBe(false);
    expect(await code(card('nope', 0, 0))).toMatchObject({
      code: 'WIDGET_UNKNOWN',
      field: 'widgets.0',
    });
    expect(await code(card('orders_to_fulfill', 0, 0, 2, 2))).toMatchObject({
      code: 'WIDGET_SIZE_INVALID',
    });
    expect(await code(card('orders_to_fulfill', 10, 0))).toMatchObject({
      code: 'WIDGET_SIZE_INVALID',
    });
    expect(await code(card('low_stock', 0, 0, 4, 4, { limit: 500 }))).toMatchObject({
      code: 'WIDGET_CONFIG_INVALID',
    });
    expect(
      await code(card('orders_to_fulfill', 0, 0), card('delivery_exceptions', 3, 1)),
    ).toMatchObject({ code: 'LAYOUT_OVERLAP', field: 'widgets.1' });
    expect(
      await code(card('orders_to_fulfill', 0, 0), {
        ...card('delivery_exceptions', 4, 0),
        instance_id: 'orders_to_fulfill-0-0',
      }),
    ).toMatchObject({ code: 'UNIQUE' });
  });
});
