import { QueryClient } from '@tanstack/react-query';
import { RouterProvider, createMemoryHistory } from '@tanstack/react-router';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { Providers } from '../src/app/providers';
import { createAppRouter } from '../src/app/router';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

const USER = {
  id: 'usr_1',
  email: 'ana@example.com',
  email_verified: true,
  full_name: 'Ana Anić',
  phone: null,
  avatar_url: null,
  locale: 'en-US',
  dashboard_language: 'en',
  timezone: 'Europe/Sarajevo',
  date_format: 'locale',
  marketing_opt_in: false,
  status: 'active',
  has_password: true,
  login_methods: ['password'],
  password_set_at: '2026-01-01T00:00:00.000Z',
  mfa: {
    enabled: true,
    default_factor_id: 'fac_1',
    recovery_codes_remaining: 7,
    factors: [
      {
        id: 'fac_1',
        type: 'totp',
        name: 'Phone app',
        is_passwordless: false,
        backed_up: null,
        created_at: '2026-01-02T00:00:00.000Z',
        last_used_at: null,
      },
      {
        id: 'fac_2',
        type: 'webauthn',
        name: 'MacBook',
        is_passwordless: true,
        backed_up: true,
        created_at: '2026-01-03T00:00:00.000Z',
        last_used_at: '2026-02-01T00:00:00.000Z',
      },
    ],
  },
  org_requirements: [],
  managed_by_scim: false,
  csrf_token: null,
  must_change_password: false,
  deletion_requested_at: null,
  created_at: '2025-12-01T00:00:00.000Z',
  version: 3,
};

function renderAccount(path: string, handlers: Record<string, (body: unknown) => Response> = {}) {
  const writes: { url: string; body: unknown }[] = [];
  const fetchFn = (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = input instanceof Request ? input.url : String(input);
    const method = init?.method ?? 'GET';
    const body: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : null;
    if (method !== 'GET') writes.push({ url, body });
    for (const [pattern, handler] of Object.entries(handlers)) {
      if (url.includes(pattern)) return Promise.resolve(handler(body));
    }
    if (url.startsWith('/org/api/me/security-events'))
      return Promise.resolve(
        json(200, {
          items: [
            {
              id: 'evt_1',
              type: 'password.changed',
              severity: 'warning',
              outcome: 'success',
              occurred_at: '2026-03-01T10:00:00.000Z',
              auth_method: null,
              ip_masked: '10.0.0.0',
              country: 'BA',
              city: 'Banja Luka',
              browser: 'Firefox',
              details: {},
            },
          ],
          next_cursor: null,
        }),
      );
    if (url === '/org/api/me') return Promise.resolve(json(200, USER));
    return Promise.resolve(
      json(404, { errors: [{ code: 'NOT_FOUND', message: 'x' }], request_id: 'r' }),
    );
  };
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createAppRouter({
    queryClient,
    api: { baseUrl: '', fetch: fetchFn },
    history: createMemoryHistory({ initialEntries: [path] }),
  });
  render(
    <Providers queryClient={queryClient}>
      <RouterProvider router={router} />
    </Providers>,
  );
  return { writes };
}

describe('account security', () => {
  it('shows the password, every factor, the recovery code count and the activity', async () => {
    renderAccount('/account/security');
    const twoStep = await screen.findByRole('region', { name: 'Two-step verification' });
    expect(within(twoStep).getByText('On')).toBeInTheDocument();
    expect(within(twoStep).getByText('Phone app')).toBeInTheDocument();
    expect(within(twoStep).getByText('MacBook')).toBeInTheDocument();
    expect(within(twoStep).getByText('Default')).toBeInTheDocument();
    expect(screen.getByText('7 of 10 remaining')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Change password' })).toBeInTheDocument();
    expect(await screen.findByText('Password changed')).toBeInTheDocument();
  });

  it('removes a factor after confirmation', async () => {
    const user = userEvent.setup();
    const { writes } = renderAccount('/account/security', {
      '/me/mfa-factors/fac_2': () => json(200, { ok: true }),
    });
    const twoStep = await screen.findByRole('region', { name: 'Two-step verification' });
    const row = within(twoStep).getByText('MacBook').closest('li');
    if (!row) throw new Error('row');
    await user.click(within(row).getByRole('button', { name: 'Remove' }));
    const dialog = await screen.findByRole('dialog', { name: 'Remove MacBook?' });
    await user.click(within(dialog).getByRole('button', { name: 'Remove' }));
    await screen.findByRole('region', { name: 'Two-step verification' });
    expect(writes.some((write) => write.url.endsWith('/me/mfa-factors/fac_2'))).toBe(true);
  });
});

describe('profile', () => {
  it('saves the changed fields with the version it loaded', async () => {
    const user = userEvent.setup();
    const { writes } = renderAccount('/account/profile', {
      '/org/api/me': (body) =>
        json(200, body === null ? USER : { ...USER, full_name: 'Ana B.', version: 4 }),
    });
    const name = await screen.findByLabelText('Full name');
    await user.clear(name);
    await user.type(name, 'Ana B.');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Profile saved.')).toBeInTheDocument();
    expect(writes[0]?.body).toEqual({ full_name: 'Ana B.', expected_version: 3 });
  });

  it('asks to reload when the profile was changed elsewhere', async () => {
    const user = userEvent.setup();
    renderAccount('/account/profile', {
      '/org/api/me': (body) =>
        body === null
          ? json(200, USER)
          : json(409, { errors: [{ code: 'CONFLICT', message: 'x' }], request_id: 'r' }),
    });
    const name = await screen.findByLabelText('Full name');
    await user.type(name, '!');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('changed elsewhere');
    expect(screen.getByRole('button', { name: 'Reload' })).toBeInTheDocument();
  });
});
