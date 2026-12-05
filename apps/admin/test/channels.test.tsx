import { channelGet } from '@commerce/contracts';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { renderDashboard } from './dashboard-fixture';

const CHANNEL = channelGet.output.parse({
  id: 'chn_1',
  name: 'Bosnia shop',
  slug: 'ba',
  code: 'BA',
  channel_type: 'online_store',
  description: null,
  currency_code: 'BAM',
  default_country: 'BA',
  default_locale: 'bs',
  countries: [{ code: 'BA', name: 'Bosnia and Herzegovina' }],
  locales: ['bs'],
  status: 'inactive',
  status_reason: null,
  first_activated_at: null,
  activated_at: null,
  deactivated_at: null,
  is_default: true,
  timezone: null,
  storefront_base_url: null,
  url_templates: {},
  effective_url_templates: {},
  allowed_origins: [],
  owner_app_id: null,
  color: null,
  sort_order: 0,
  external_reference: null,
  has_orders: false,
  settings: {},
  version: 2,
  metadata: {},
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-01T00:00:00.000Z',
});

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

function render(path: string, permissions: string[]) {
  const sent: { method: string; url: string; body: Record<string, unknown> }[] = [];
  const view = renderDashboard(path, {
    permissions,
    handle: (url, init) => {
      if (!url.startsWith('/env/api/channel')) return undefined;
      if (init?.method === 'PATCH') {
        const body = JSON.parse(init.body as string) as Record<string, unknown>;
        sent.push({ method: 'PATCH', url, body });
        return json(200, { ...CHANNEL, ...body, version: 3 });
      }
      if (init?.method === 'POST') {
        sent.push({ method: 'POST', url, body: {} });
        return json(422, {
          errors: [
            {
              code: 'CHANNEL_NOT_READY',
              message: 'Not ready',
              message_key: 'x',
              details: {
                checks: [{ key: 'k', level: 'blocking', message: 'No countries', fix_link: null }],
              },
            },
          ],
          request_id: 'r',
          documentation_url: 'd',
        });
      }
      return json(200, CHANNEL);
    },
  });
  return { ...view, sent };
}

const DETAIL = '/demo/webshop/production/settings/channels/chn_1';

describe('channel detail', () => {
  it('saves a changed name with the version it read', async () => {
    const user = userEvent.setup();
    const { sent } = render(DETAIL, ['channels:read', 'channels:write']);
    const name = await screen.findByLabelText('Name');
    expect(name).toHaveValue('Bosnia shop');
    await user.clear(name);
    await user.type(name, 'Shop BA');
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Saved');
    expect(sent[0]?.body).toMatchObject({ name: 'Shop BA', expected_version: 2 });
  });

  it('is read-only without channels:write', async () => {
    render(DETAIL, ['channels:read']);
    expect(await screen.findByLabelText('Name')).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Activate' })).toBeNull();
  });

  it('lists the blocking checks when activation is refused', async () => {
    const user = userEvent.setup();
    render(DETAIL, ['channels:read', 'channels:write']);
    await user.click(await screen.findByRole('button', { name: 'Activate' }));
    expect(await screen.findByText('No countries')).toBeInTheDocument();
  });

  it('shows the 403 page without channels:read', async () => {
    render(DETAIL, ['orders:read']);
    expect(await screen.findByText(/don't have access/)).toBeInTheDocument();
  });
});
