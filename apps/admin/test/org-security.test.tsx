import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { renderDashboard } from './dashboard-fixture';
import { failure, json, member, page, recorder, role } from './org-fixture';

vi.setConfig({ testTimeout: 15_000 });

async function pick(user: ReturnType<typeof userEvent.setup>, trigger: HTMLElement, name: string) {
  await user.click(trigger);
  await user.click(await screen.findByRole('option', { name }));
}

function permission(
  code: string,
  scope: 'org' | 'environment',
  overrides: Record<string, unknown> = {},
) {
  const [resource = '', action = ''] = code.split(/[:.]/).slice(-2);
  return {
    code,
    resource,
    action,
    scope,
    module: 'F02',
    group_key: scope === 'org' ? 'organization' : code.split(':')[0],
    name: `Name of ${code}`,
    description: '',
    implies: [],
    is_sensitive: false,
    is_channel_scoped: false,
    requires_entitlement: null,
    is_grantable_to_users: true,
    available: true,
    sort: 0,
    ...overrides,
  };
}

const CATALOG = [
  permission('orders:read', 'environment'),
  permission('orders:refund', 'environment', { implies: ['orders:read'], is_sensitive: true }),
  permission('org.members:read', 'org'),
  permission('org.billing:manage', 'org'),
];

type Setup = { routes?: (url: string, method: string) => Response | undefined };

function render(path: string, setup: Setup = {}) {
  const rec = recorder();
  const view = renderDashboard(path, {
    handle: (url, init) => {
      if (!url.startsWith('/org/api/') || url === '/org/api/organization/demo') return undefined;
      rec.record(url, init);
      const method = init?.method ?? 'GET';
      const custom = setup.routes?.(url, method);
      if (custom) return custom;
      if (url.startsWith('/org/api/permission')) return json(200, { items: CATALOG });
      return undefined;
    },
  });
  return { ...view, requests: rec.requests };
}

const ROLES = [
  role('rol_admin', 'Admin', { key: 'admin', is_system: true, level: 'org' }),
  role('rol_custom', 'Packers', {
    level: 'store',
    assignment_count: 2,
    permission_codes: ['orders:read'],
  }),
  role('rol_other', 'Pickers', { level: 'store', permission_codes: ['orders:read'] }),
];

const listRoles = (url: string, method: string) =>
  method === 'GET' && url.startsWith('/org/api/role') ? json(200, page(ROLES)) : undefined;

describe('custom roles (F02.7)', () => {
  it('creates a role from the permission picker, with implied codes greyed out', async () => {
    const user = userEvent.setup();
    const { requests } = render('/o/demo/roles', {
      routes: (url, method) =>
        method === 'POST' && url === '/org/api/role' ? json(201, ROLES[1]) : listRoles(url, method),
    });
    await user.click(await screen.findByRole('button', { name: 'Create role' }));
    await user.type(await screen.findByLabelText('Name'), 'Refunds');
    const refund = screen.getByRole('checkbox', { name: /orders:refund/ });
    await user.click(refund);
    const read = screen.getByRole('checkbox', { name: /orders:read/ });
    expect(read).toBeChecked();
    expect(read).toBeDisabled();
    expect(screen.getByText('implied by orders:refund')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Save role' }));
    await waitFor(() => {
      expect(requests.some((r) => r.method === 'POST' && r.url === '/org/api/role')).toBe(true);
    });
    expect(requests.find((r) => r.method === 'POST')?.body).toMatchObject({
      level: 'store',
      name: 'Refunds',
      permission_codes: ['orders:refund'],
    });
  });

  it('asks for at least one permission and disables codes the caller lacks', async () => {
    const user = userEvent.setup();
    render('/o/demo/roles', { routes: listRoles });
    await user.click(await screen.findByRole('button', { name: 'Create role' }));
    await screen.findByLabelText('Name');
    expect(screen.getByText('Select at least one permission.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save role' })).toBeDisabled();
    await pick(user, screen.getByLabelText('Level'), 'Organization');
    // The caller holds org.members:read but not org.billing:manage.
    expect(screen.getByRole('checkbox', { name: /org\.members:read/ })).toBeEnabled();
    expect(screen.getByRole('checkbox', { name: /org\.billing:manage/ })).toBeDisabled();
  });

  it('names the permissions behind a PRIVILEGE_ESCALATION answer', async () => {
    const user = userEvent.setup();
    render('/o/demo/roles', {
      routes: (url, method) =>
        method === 'POST' && url === '/org/api/role'
          ? failure(403, 'PRIVILEGE_ESCALATION', { missing_codes: ['orders:refund'] })
          : listRoles(url, method),
    });
    await user.click(await screen.findByRole('button', { name: 'Create role' }));
    await user.type(await screen.findByLabelText('Name'), 'Refunds');
    await user.click(screen.getByRole('checkbox', { name: /orders:refund/ }));
    await user.click(screen.getByRole('button', { name: 'Save role' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      "You can't grant permissions you don't have: orders:refund.",
    );
  });

  it('keeps system roles read-only and offers to duplicate them', async () => {
    const user = userEvent.setup();
    const { requests } = render('/o/demo/roles', {
      routes: (url, method) =>
        method === 'POST' && url.endsWith('/duplicate')
          ? json(201, ROLES[1])
          : listRoles(url, method),
    });
    await user.click(await screen.findByRole('button', { name: 'Admin' }));
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Delete' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Duplicate' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Duplicate' }));
    await waitFor(() => {
      expect(requests.some((r) => r.url === '/org/api/role/rol_admin/duplicate')).toBe(true);
    });
    expect(requests.find((r) => r.url.endsWith('/duplicate'))?.body).toEqual({
      name: 'Admin (copy)',
    });
  });

  it('deletes a role in use only after choosing the role members move to', async () => {
    const user = userEvent.setup();
    const { requests } = render('/o/demo/roles', {
      routes: (url, method) =>
        method === 'DELETE' ? json(200, { ok: true }) : listRoles(url, method),
    });
    await user.click(await screen.findByRole('button', { name: 'Packers' }));
    await user.click(screen.getByRole('button', { name: 'Delete' }));
    const dialog = await screen.findByRole('dialog');
    const confirm = within(dialog).getByRole('button', { name: 'Delete' });
    expect(confirm).toBeDisabled();
    await pick(user, within(dialog).getByLabelText('Reassign members to'), 'Pickers');
    await user.click(confirm);
    await waitFor(() => {
      expect(requests.some((r) => r.method === 'DELETE')).toBe(true);
    });
    const call = requests.find((r) => r.method === 'DELETE');
    expect(call?.url).toBe('/org/api/role/rol_custom');
    expect(call?.body).toEqual({ reassign_to_role_id: 'rol_other' });
  });
});

const IMPACT = { members_without_mfa: 0, members_outside_domains: 0, members: [] };

describe('security policy (F02.9)', () => {
  it('previews the impact before saving, then saves with the version', async () => {
    const user = userEvent.setup();
    const { requests } = render('/o/demo/security/policies', {
      routes: (url, method) => {
        if (url.endsWith('/security-policy/preview')) {
          return json(200, {
            impact: {
              members_without_mfa: 4,
              members_outside_domains: 0,
              members: [{ member_id: 'mem_2', email: 'marko@acme.test', reasons: ['no_mfa'] }],
            },
          });
        }
        if (method === 'PUT') {
          return json(200, {
            id: 'org_1',
            impact: IMPACT,
          });
        }
        return undefined;
      },
    });
    await user.click(await screen.findByLabelText('Require MFA for all members'));
    await user.click(screen.getByLabelText('Authenticator app'));
    await user.click(screen.getByRole('button', { name: 'Save policy' }));
    expect(await screen.findByText("4 members don't have MFA yet.")).toBeInTheDocument();
    expect(screen.getByText(/marko@acme\.test/)).toBeInTheDocument();
    expect(requests.some((r) => r.method === 'PUT')).toBe(false);
    await user.click(screen.getByRole('button', { name: 'Confirm and save' }));
    await waitFor(() => {
      expect(requests.some((r) => r.method === 'PUT')).toBe(true);
    });
    expect(requests.find((r) => r.method === 'PUT')?.body).toMatchObject({
      mfa_required: true,
      mfa_allowed_methods: ['totp'],
      expected_version: 1,
    });
  });

  it('shows the invalid CIDR next to the IP allowlist', async () => {
    const user = userEvent.setup();
    const { requests } = render('/o/demo/security/policies', {
      routes: (url) =>
        url.endsWith('/security-policy/preview')
          ? failure(
              422,
              'INVALID',
              { reason: 'invalid_cidr', value: '10.0.0.0/99' },
              'ip_allowlist',
            )
          : undefined,
    });
    await user.type(await screen.findByLabelText('IP allowlist'), '10.0.0.0/99');
    await user.click(screen.getByRole('button', { name: 'Save policy' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      '"10.0.0.0/99" is not a valid IP range.',
    );
    expect(requests.find((r) => r.url.endsWith('/preview'))?.body).toMatchObject({
      ip_allowlist: ['10.0.0.0/99'],
    });
  });

  it('explains a feature missing from the plan', async () => {
    const user = userEvent.setup();
    render('/o/demo/security/policies', {
      routes: (url) =>
        url.endsWith('/security-policy/preview')
          ? failure(402, 'FEATURE_NOT_IN_PLAN', { feature: 'security.ip_allowlist' })
          : undefined,
    });
    await user.click(await screen.findByRole('button', { name: 'Save policy' }));
    expect(await screen.findByRole('alert')).toHaveTextContent("This isn't included in your plan.");
  });

  it('is read-only without org.settings:manage_security', async () => {
    renderDashboard('/o/demo/security/policies', { orgPermissions: ['org.settings:read'] });
    expect(await screen.findByLabelText('Require MFA for all members')).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Save policy' })).toBeNull();
  });
});

describe('ownership transfer (F02.9)', () => {
  const targets = page([member('mem_2', 'Marko Petrović')]);

  it('offers ownership to a member after a confirmation', async () => {
    const user = userEvent.setup();
    const { requests } = render('/o/demo/settings', {
      routes: (url, method) => {
        if (url.endsWith('/ownership-transfer')) return json(200, { transfer: null });
        if (url.startsWith('/org/api/member')) return json(200, targets);
        if (url.startsWith('/org/api/role')) return json(200, page(ROLES));
        if (method === 'POST' && url.endsWith('/transfer-ownership')) {
          return json(200, { pending_until: '2026-12-09T00:00:00.000Z' });
        }
        return undefined;
      },
    });
    const select = await screen.findByLabelText('New Owner');
    await pick(user, select, 'Marko Petrović');
    await user.click(screen.getByRole('button', { name: 'Transfer ownership' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Offer ownership to Marko Petrović?')).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Transfer ownership' }));
    await waitFor(() => {
      expect(requests.some((r) => r.url === '/org/api/organization/org_1/transfer-ownership')).toBe(
        true,
      );
    });
    expect(requests.find((r) => r.url.endsWith('/transfer-ownership'))?.body).toEqual({
      target_member_id: 'mem_2',
    });
  });

  it('shows a pending transfer and cancels it', async () => {
    const user = userEvent.setup();
    const { requests } = render('/o/demo/settings', {
      routes: (url, method) => {
        if (url.endsWith('/ownership-transfer')) {
          return json(200, {
            transfer: {
              target_member_id: 'mem_2',
              requested_by_user_id: 'usr_1',
              demote_to_role_id: null,
              expires_at: '2026-12-09T00:00:00.000Z',
            },
          });
        }
        if (url === '/org/api/member/mem_2') {
          return json(200, {
            ...member('mem_2', 'Marko Petrović'),
            assignments: [],
            effective_summary: { is_owner: false, super_access: false, org_codes: [] },
          });
        }
        if (method === 'POST' && url.endsWith('/cancel-ownership-transfer')) {
          return json(200, { id: 'org_1' });
        }
        return undefined;
      },
    });
    expect(await screen.findByText(/Ownership was offered to Marko Petrović/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Cancel transfer' }));
    await waitFor(() => {
      expect(
        requests.some((r) => r.url === '/org/api/organization/org_1/cancel-ownership-transfer'),
      ).toBe(true);
    });
  });

  it('is not shown to members without org.ownership:transfer', async () => {
    renderDashboard('/o/demo/settings', { orgPermissions: ['org.settings:read'] });
    await screen.findByRole('heading', { level: 1, name: 'Organization settings' });
    expect(screen.queryByText('Transfer ownership')).toBeNull();
  });
});
