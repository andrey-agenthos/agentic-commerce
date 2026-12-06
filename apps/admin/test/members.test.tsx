import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

vi.setConfig({ testTimeout: 15_000 });
import { ORGANIZATION, renderDashboard } from './dashboard-fixture';
import { failure, json, member, page, recorder, role } from './org-fixture';

const ROLES = [
  role('rol_owner', 'Owner', { key: 'owner', is_system: true }),
  role('rol_admin', 'Admin', { key: 'admin', is_system: true }),
  role('rol_dev', 'Developer', { key: 'developer', is_system: true }),
  role('rol_store', 'Store manager', { level: 'store', is_system: true }),
];

function invitation(id: string, email: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    email,
    status: 'pending',
    assignments: [{ role_id: 'rol_admin', scope_type: 'organization' }],
    message: null,
    requires_sso: false,
    invited_by: { id: 'usr_1', email: 'ana@acme.test', full_name: 'Ana' },
    expires_at: '2099-01-01T00:00:00.000Z',
    send_count: 1,
    last_sent_at: '2026-12-01T00:00:00.000Z',
    last_delivery_status: null,
    accepted_at: null,
    created_at: '2026-12-01T00:00:00.000Z',
    version: 2,
    ...overrides,
  };
}

type Setup = {
  orgPermissions?: string[];
  routes?: (url: string, method: string) => Response | undefined;
};

function render(path: string, setup: Setup = {}) {
  const rec = recorder();
  const view = renderDashboard(path, {
    ...(setup.orgPermissions ? { orgPermissions: setup.orgPermissions } : {}),
    handle: (url, init) => {
      if (!url.startsWith('/org/api/') || url.startsWith('/org/api/dashboard')) return undefined;
      if (url === '/org/api/organization/demo') return undefined;
      rec.record(url, init);
      const method = init?.method ?? 'GET';
      const custom = setup.routes?.(url, method);
      if (custom) return custom;
      if (url.startsWith('/org/api/role')) return json(200, page(ROLES));
      if (url === '/org/api/member' || url.startsWith('/org/api/member?')) {
        return json(
          200,
          page([
            member('mem_1', 'Ana Kovač', {
              org_role: { id: 'rol_owner', key: 'owner', name: 'Owner' },
            }),
            member('mem_2', 'Marko Petrović', {
              has_mfa: false,
              outside_allowed_domains: true,
              last_active_at: '2026-12-01T10:00:00.000Z',
            }),
            member('mem_3', 'Jelena Ilić', { status: 'suspended' }),
          ]),
        );
      }
      if (url.startsWith('/org/api/invitation') && method === 'GET') {
        return json(200, page([invitation('inv_1', 'new@acme.test')]));
      }
      return undefined;
    },
  });
  return { ...view, requests: rec.requests };
}

describe('members list (F02.5)', () => {
  it('shows members with role, MFA, domain flag and status', async () => {
    render('/o/demo/members');
    const table = await screen.findByRole('table', { name: 'Members' });
    const marko = within(table).getByRole('row', { name: /Marko Petrović/ });
    expect(within(marko).getByText('No MFA')).toBeInTheDocument();
    expect(within(marko).getByText('Outside allowed domains')).toBeInTheDocument();
    expect(within(table).getByRole('row', { name: /Jelena/ })).toHaveTextContent('Suspended');
    expect(within(table).getByRole('row', { name: /Ana/ })).toHaveTextContent('Owner');
  });

  it('keeps the filters in the URL and sends them to member.list', async () => {
    const user = userEvent.setup();
    const { requests, router } = render('/o/demo/members');
    await screen.findByRole('table');
    await user.selectOptions(screen.getByLabelText('Status'), 'suspended');
    await waitFor(() => {
      expect(requests.some((r) => r.url.includes('status=suspended'))).toBe(true);
    });
    expect(router.state.location.search).toMatchObject({ status: 'suspended' });
  });

  it('suspends a member after a confirmation', async () => {
    const user = userEvent.setup();
    const { requests } = render('/o/demo/members', {
      routes: (url, method) =>
        method === 'POST' && url.endsWith('/suspend')
          ? json(200, member('mem_2', 'Marko'))
          : undefined,
    });
    await user.click(await screen.findByRole('button', { name: 'Suspend Marko Petrović' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Suspend Marko Petrović?')).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Suspend' }));
    await waitFor(() => {
      expect(
        requests.some((r) => r.method === 'POST' && r.url === '/org/api/member/mem_2/suspend'),
      ).toBe(true);
    });
  });

  it('explains LAST_OWNER and SELF_DEMOTION in words', async () => {
    const user = userEvent.setup();
    render('/o/demo/members', {
      routes: (url, method) =>
        method === 'DELETE'
          ? failure(409, 'LAST_OWNER')
          : method === 'POST' && url.endsWith('/suspend')
            ? failure(409, 'SELF_DEMOTION')
            : undefined,
    });
    await user.click(await screen.findByRole('button', { name: 'Remove Ana Kovač' }));
    await user.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'Remove' }),
    );
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'The organization needs at least one active Owner.',
    );
    await user.click(screen.getByRole('button', { name: 'Suspend Marko Petrović' }));
    await user.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'Suspend' }),
    );
    expect(
      await screen.findByText("You can't reduce, suspend or remove your own access."),
    ).toBeInTheDocument();
  });

  it('hides the actions the user lacks the permission for', async () => {
    render('/o/demo/members', { orgPermissions: ['org.members:read'] });
    await screen.findByRole('table');
    expect(screen.queryByRole('button', { name: /^Suspend/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Remove/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Invite members' })).toBeNull();
  });

  it('shows the 403 page without org.members:read', async () => {
    const { urls } = render('/o/demo/members', { orgPermissions: [] });
    expect(await screen.findByText(/org\.members:read|permission/i)).toBeInTheDocument();
    expect(urls.some((url) => url.startsWith('/org/api/member'))).toBe(false);
  });
});

describe('invitations (F02.6)', () => {
  it('sends the invitations and lists the skipped emails with their reason', async () => {
    const user = userEvent.setup();
    const { requests } = render('/o/demo/members', {
      routes: (url, method) =>
        method === 'POST' && url === '/org/api/invitation'
          ? json(201, {
              items: [invitation('inv_9', 'new@acme.test')],
              skipped: [
                { email: 'ana@acme.test', code: 'ALREADY_MEMBER' },
                { email: 'x@other.test', code: 'EMAIL_DOMAIN_NOT_ALLOWED' },
              ],
            })
          : undefined,
    });
    await user.click(await screen.findByRole('button', { name: 'Invite members' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(
      within(dialog).getByLabelText('Email addresses'),
      'new@acme.test, ana@acme.test\nx@other.test',
    );
    await within(dialog).findByRole('option', { name: 'Developer' });
    await user.selectOptions(within(dialog).getByLabelText('Organization role'), 'rol_dev');
    await user.click(within(dialog).getByRole('button', { name: 'Send 3 invitations' }));
    expect(await within(dialog).findByText('1 invitation sent.')).toBeInTheDocument();
    expect(within(dialog).getByText('Already a member.')).toBeInTheDocument();
    expect(within(dialog).getByText('Not an allowed email domain.')).toBeInTheDocument();
    const post = requests.find((r) => r.method === 'POST' && r.url === '/org/api/invitation');
    expect(post?.body).toMatchObject({
      emails: ['new@acme.test', 'ana@acme.test', 'x@other.test'],
      assignments: [{ role_id: 'rol_dev', scope_type: 'organization' }],
    });
  });

  it('refuses more than 50 addresses', async () => {
    const user = userEvent.setup();
    render('/o/demo/members');
    await user.click(await screen.findByRole('button', { name: 'Invite members' }));
    const dialog = await screen.findByRole('dialog');
    const emails = Array.from({ length: 51 }, (_, i) => `p${String(i)}@acme.test`).join(' ');
    await user.click(within(dialog).getByLabelText('Email addresses'));
    await user.paste(emails);
    expect(
      await within(dialog).findByText('Invite at most 50 people at once.'),
    ).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: /^Send/ })).toBeDisabled();
  });

  it('lists invitations on their tab, resends and revokes', async () => {
    const user = userEvent.setup();
    const { requests, router } = render('/o/demo/members?tab=invitations', {
      routes: (url, method) =>
        method === 'POST' ? json(200, invitation('inv_1', 'new@acme.test')) : undefined,
    });
    const table = await screen.findByRole('table', { name: 'Invitations' });
    expect(within(table).getByText('new@acme.test')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Resend invitation for new@acme.test' }));
    await waitFor(() => {
      expect(requests.some((r) => r.url === '/org/api/invitation/inv_1/resend')).toBe(true);
    });
    await user.click(screen.getByRole('button', { name: 'Revoke invitation for new@acme.test' }));
    await user.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'Revoke' }),
    );
    await waitFor(() => {
      expect(requests.some((r) => r.url === '/org/api/invitation/inv_1/revoke')).toBe(true);
    });
    expect(router.state.location.search).toMatchObject({ tab: 'invitations' });
  });
});

describe('member detail (F02.5)', () => {
  const detail = (overrides: Record<string, unknown> = {}) => ({
    ...member('mem_2', 'Marko Petrović', overrides),
    assignments: [
      {
        id: 'ras_1',
        role: { id: 'rol_admin', key: 'admin', name: 'Admin', level: 'org' },
        scope_type: 'organization',
        store_id: null,
        environment_id: null,
        environment_types: null,
        channel_ids: null,
        expires_at: null,
        source: 'manual',
        source_ref: null,
        granted_by_user_id: null,
      },
      {
        id: 'ras_2',
        role: { id: 'rol_store', key: null, name: 'Store manager', level: 'store' },
        scope_type: 'store',
        store_id: 'sto_1',
        environment_id: null,
        environment_types: null,
        channel_ids: null,
        expires_at: null,
        source: 'scim',
        source_ref: null,
        granted_by_user_id: null,
      },
    ],
    effective_summary: { is_owner: false, super_access: false, org_codes: [] },
  });

  it('shows the assignments, locks managed ones and changes the organization role', async () => {
    const user = userEvent.setup();
    const { requests } = render('/o/demo/members/mem_2', {
      routes: (url, method) =>
        url === '/org/api/member/mem_2'
          ? json(200, detail())
          : method === 'PUT' && url === '/org/api/member/mem_2/roles'
            ? json(
                200,
                detail({ org_role: { id: 'rol_dev', key: 'developer', name: 'Developer' } }),
              )
            : undefined,
    });
    expect(await screen.findByText('Managed by your identity provider')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Remove access/ })).toBeNull();
    const select = await screen.findByLabelText('Organization role');
    await within(select).findByRole('option', { name: 'Developer' });
    await user.selectOptions(select, 'rol_dev');
    await user.click(screen.getByRole('button', { name: 'Change role' }));
    expect(await screen.findByText('Role updated.')).toBeInTheDocument();
    const put = requests.find((r) => r.method === 'PUT');
    expect(put?.body).toMatchObject({
      expected_version: 3,
      assignments: [{ role_id: 'rol_dev', scope_type: 'organization' }],
    });
  });

  it('says a recent sign-in is needed when the step-up check fails', async () => {
    const user = userEvent.setup();
    render('/o/demo/members/mem_2', {
      routes: (url, method) =>
        url === '/org/api/member/mem_2'
          ? json(200, detail())
          : method === 'PUT'
            ? failure(401, 'STEP_UP_REQUIRED')
            : undefined,
    });
    const select = await screen.findByLabelText('Organization role');
    await within(select).findByRole('option', { name: 'Developer' });
    await user.selectOptions(select, 'rol_dev');
    await user.click(screen.getByRole('button', { name: 'Change role' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('needs a recent sign-in');
  });

  it('resets MFA for Owners only', async () => {
    const user = userEvent.setup();
    const { requests, unmount } = render('/o/demo/members/mem_2', {
      routes: (url, method) =>
        url === '/org/api/member/mem_2'
          ? json(200, detail())
          : method === 'POST' && url.endsWith('/reset-mfa')
            ? json(200, { ok: true })
            : undefined,
    });
    await user.click(await screen.findByRole('button', { name: 'Reset MFA' }));
    await user.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'Reset MFA' }),
    );
    expect(await screen.findByText('MFA was reset.')).toBeInTheDocument();
    expect(requests.some((r) => r.url === '/org/api/member/mem_2/reset-mfa')).toBe(true);
    unmount();
    render('/o/demo/members/mem_2', {
      orgPermissions: ['org.members:read', 'org.members:write'],
      routes: (url) => (url === '/org/api/member/mem_2' ? json(200, detail()) : undefined),
    });
    await screen.findByText('Security');
    expect(screen.queryByRole('button', { name: 'Reset MFA' })).toBeNull();
  });
});

describe('invitation accept page (F02.6)', () => {
  const preview = (overrides: Record<string, unknown> = {}) => ({
    organization: { name: 'Acme', logo_url: null },
    inviter: { name: 'Ana' },
    email_masked: 'm***@acme.test',
    assignments_summary: { org_role_name: 'Admin', store_access_count: 0 },
    requires_sso: false,
    status: 'pending',
    expires_at: '2099-01-01T00:00:00.000Z',
    user_exists: true,
    ...overrides,
  });

  it('shows who invited you and accepts', async () => {
    const user = userEvent.setup();
    const { requests } = render('/invitations/accept?token=tok_abcdefgh', {
      routes: (url) =>
        url === '/org/api/invitation/preview'
          ? json(200, preview())
          : url === '/org/api/invitation/accept'
            ? json(200, {
                organization: { id: 'org_1', name: 'Acme', slug: 'acme' },
                member_id: 'mem_9',
                dropped_assignments: [],
              })
            : undefined,
    });
    expect(
      await screen.findByRole('heading', { name: 'Ana invited you to join Acme' }),
    ).toBeInTheDocument();
    expect(screen.getByText('Role: Admin')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Accept invitation' }));
    expect(await screen.findByText('You joined Acme.')).toBeInTheDocument();
    expect(requests.find((r) => r.url === '/org/api/invitation/accept')?.body).toEqual({
      token: 'tok_abcdefgh',
    });
  });

  it('offers sign-in with a return URL when not signed in', async () => {
    const user = userEvent.setup();
    render('/invitations/accept?token=tok_abcdefgh', {
      routes: (url) =>
        url === '/org/api/invitation/preview'
          ? json(200, preview())
          : url === '/org/api/invitation/accept'
            ? failure(401, 'UNAUTHENTICATED')
            : undefined,
    });
    await user.click(await screen.findByRole('button', { name: 'Accept invitation' }));
    const link = await screen.findByRole('link', { name: 'Sign in to accept' });
    expect(link.getAttribute('href')).toContain('redirect=');
    expect(decodeURIComponent(link.getAttribute('href') ?? '')).toContain(
      '/invitations/accept?token=tok_abcdefgh',
    );
  });

  it.each([
    ['INVITATION_EXPIRED', 410, 'This invitation has expired'],
    ['INVITATION_EMAIL_MISMATCH', 403, 'sent to a different email address'],
    ['SSO_REQUIRED', 403, 'requires single sign-on'],
  ])('explains %s', async (code, status, text) => {
    const user = userEvent.setup();
    render('/invitations/accept?token=tok_abcdefgh', {
      routes: (url) =>
        url === '/org/api/invitation/preview'
          ? json(200, preview())
          : url === '/org/api/invitation/accept'
            ? failure(status, code)
            : undefined,
    });
    await user.click(await screen.findByRole('button', { name: 'Accept invitation' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(text);
  });

  it('declines without signing in', async () => {
    const user = userEvent.setup();
    render('/invitations/accept?token=tok_abcdefgh', {
      routes: (url) =>
        url === '/org/api/invitation/preview'
          ? json(200, preview())
          : url === '/org/api/invitation/decline'
            ? json(200, { ok: true })
            : undefined,
    });
    await user.click(await screen.findByRole('button', { name: 'Decline' }));
    expect(await screen.findByText('You declined the invitation.')).toBeInTheDocument();
  });

  it('says so when the preview fails because the invitation expired', async () => {
    render('/invitations/accept?token=tok_abcdefgh', {
      routes: (url) =>
        url === '/org/api/invitation/preview' ? failure(410, 'INVITATION_EXPIRED') : undefined,
    });
    expect(await screen.findByRole('alert')).toHaveTextContent('This invitation has expired');
  });
});

describe('ownership acceptance page (F02.9)', () => {
  it('accepts the transfer', async () => {
    const user = userEvent.setup();
    const { requests } = render('/ownership/accept?token=tok_abcdefgh', {
      routes: (url) =>
        url === '/org/api/organization/accept-ownership'
          ? json(200, { ...ORGANIZATION, name: 'Acme', slug: 'acme' })
          : undefined,
    });
    await user.click(await screen.findByRole('button', { name: 'Accept ownership' }));
    expect(await screen.findByText('You are now the Owner of Acme.')).toBeInTheDocument();
    expect(requests.find((r) => r.url === '/org/api/organization/accept-ownership')?.body).toEqual({
      token: 'tok_abcdefgh',
    });
  });
});
