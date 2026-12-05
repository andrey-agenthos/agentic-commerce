import { dashboardContext, dashboardSwitchTargets, registry } from '@commerce/contracts';
import { describe, expect, it } from 'vitest';
import { dashboardHandlers } from '../src/dashboard/dashboard.handlers.js';
import { developmentDirectory } from '../src/dashboard/development-directory.js';
import type { OperationContext } from '../src/gateway/handlers.js';
import type { ResolvedEnvironment } from '../src/gateway/ports.js';

const environment: ResolvedEnvironment = {
  id: '0194f8a0-0000-7000-8000-000000000001',
  organizationId: '0194f8a0-0000-7000-8000-000000000002',
  storeId: '0194f8a0-0000-7000-8000-000000000003',
  kind: 'staging',
  status: 'active',
};

function contextOf(overrides: Partial<ResolvedEnvironment> | null = {}): OperationContext {
  return {
    requestId: 'req_1',
    principal: {
      actor: { type: 'user', id: 'usr_1' },
      organizationId: environment.organizationId,
      environmentId: environment.id,
      environmentAccess: 'all',
      permissions: new Set(['orders:read', 'dashboard:read']),
    },
    environment: overrides === null ? null : { ...environment, ...overrides },
  } as unknown as OperationContext;
}

describe('dashboard operations (F25 9.1)', () => {
  const handlers = dashboardHandlers(developmentDirectory);

  it('are in the registry on the surfaces the dashboard calls', () => {
    expect(registry.list('admin').map((operation) => operation.name)).toContain(
      'dashboard.context',
    );
    expect(registry.list('org').map((operation) => operation.name)).toContain(
      'dashboard.switch_targets',
    );
  });

  it('dashboard.context returns a body that matches its output schema', async () => {
    const body = await handlers.context({}, contextOf());
    expect(dashboardContext.output.safeParse(body).success).toBe(true);
    expect(body.environment.type).toBe('staging');
    expect(body.environment.banner).toEqual({ data_may_be_reset: false });
  });

  it('has no banner in production and a reset notice in sandbox (BR-F25-05)', async () => {
    expect(
      (await handlers.context({}, contextOf({ kind: 'production' }))).environment.banner,
    ).toBeNull();
    expect((await handlers.context({}, contextOf({ kind: 'sandbox' }))).environment.banner).toEqual(
      { data_may_be_reset: true },
    );
  });

  it('reports the permissions of the caller, sorted', async () => {
    expect((await handlers.context({}, contextOf())).permissions).toEqual([
      'dashboard:read',
      'orders:read',
    ]);
  });

  it('refuses a suspended environment with ENVIRONMENT_UNAVAILABLE', async () => {
    await expect(handlers.context({}, contextOf({ status: 'suspended' }))).rejects.toMatchObject({
      items: [{ code: 'ENVIRONMENT_UNAVAILABLE' }],
    });
  });

  it('dashboard.switch_targets matches its output schema', async () => {
    const body = await handlers.switchTargets({}, contextOf(null));
    expect(dashboardSwitchTargets.output.safeParse(body).success).toBe(true);
    expect(body.environments.map((item) => item.type)).toContain('production');
  });
});
