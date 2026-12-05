import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { defineMessage } from '../src/shared/i18n';
import { registerChannelTab } from '../src/features/channels';
import { CHANNEL } from './channel-fixture';
import { renderDashboard } from './dashboard-fixture';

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

describe('module tabs on the channel detail', () => {
  it('mounts a registered tab for users with its permission only', async () => {
    registerChannelTab({
      key: 'fulfilment',
      label: defineMessage({ key: 'test.fulfilment', source: 'Fulfilment' }),
      permission: 'warehouses:read',
      component: ({ channel }) => <p>Warehouses of {channel.name}</p>,
    });
    const view = render(`${DETAIL}?tab=fulfilment`, ['channels:read', 'warehouses:read']);
    expect(await screen.findByText('Warehouses of Bosnia shop')).toBeInTheDocument();
    view.unmount();
    render(`${DETAIL}?tab=fulfilment`, ['channels:read']);
    await screen.findByRole('heading', { name: 'Bosnia shop' });
    expect(screen.queryByRole('tab', { name: 'Fulfilment' })).toBeNull();
    expect(screen.queryByText('Warehouses of Bosnia shop')).toBeNull();
  });
});
