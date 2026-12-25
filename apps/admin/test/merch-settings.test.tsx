import { DEFAULT_MERCHANDISING_SETTINGS } from '@commerce/contracts';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { renderDashboard } from './dashboard-fixture';
import { json } from './media-fixture';

const PATH = '/demo/webshop/production/merchandising/settings';
const WRITER = ['merchandising:read', 'merchandising:write'];

type Sent = { method: string; path: string; body: unknown };

const SETTINGS = {
  settings: {
    ...DEFAULT_MERCHANDISING_SETTINGS,
    reason_labels: { color_match: { en: 'Matches your {color}', bs: 'Uz tvoju boju' } },
  },
  version: 3,
  updated_at: '2026-12-01T00:00:00.000Z',
};

function render(permissions = WRITER) {
  const sent: Sent[] = [];
  renderDashboard(PATH, {
    permissions,
    handle: (url, init) => {
      if (!url.startsWith('/env/api/')) return undefined;
      const method = init?.method ?? 'GET';
      const body: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : null;
      const route = url.slice('/env/api'.length).split('?')[0] ?? '';
      sent.push({ method, path: route, body });
      if (route === '/merchandising-settings' && method === 'GET') return json(200, SETTINGS);
      if (route === '/merchandising-settings' && method === 'PATCH') {
        const patch = body as Record<string, unknown>;
        return json(200, {
          ...SETTINGS,
          settings: { ...SETTINGS.settings, ...patch, expected_version: undefined },
          version: 4,
        });
      }
      return undefined;
    },
  });
  return sent;
}

describe('merchandising settings (F11.18, §12.8)', () => {
  it('sends only the changed sections, whole, with the version it read', async () => {
    const user = userEvent.setup();
    const sent = render();
    const weights = await screen.findByRole('region', { name: 'Blend weights' });
    const coview = within(weights).getByLabelText('Co-view');
    await user.clear(coview);
    await user.type(coview, '0.5');
    const copurchase = screen.getByRole('region', { name: 'Co-purchase' });
    const orders = within(copurchase).getByLabelText('Minimum orders with the pair');
    await user.clear(orders);
    await user.type(orders, '5');
    const labels = screen.getByRole('region', { name: 'Reason labels' });
    await user.clear(within(labels).getByLabelText('Matching colour in en'));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Merchandising settings saved.')).toBeInTheDocument();
    const patch = sent.find((call) => call.method === 'PATCH');
    expect(patch?.body).toEqual({
      origin_weights: { ...DEFAULT_MERCHANDISING_SETTINGS.origin_weights, coview: 0.5 },
      copurchase: { ...DEFAULT_MERCHANDISING_SETTINGS.copurchase, min_pair_orders: 5 },
      // The label of a locale the form does not show (bs) is kept.
      reason_labels: { color_match: { bs: 'Uz tvoju boju' } },
      expected_version: 3,
    });
  });

  it('refuses a weight above 1 without sending anything', async () => {
    const user = userEvent.setup();
    const sent = render();
    const weights = await screen.findByRole('region', { name: 'Blend weights' });
    const manual = within(weights).getByLabelText('Manual');
    await user.clear(manual);
    await user.type(manual, '2');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Enter a number from 0 to 1.')).toBeInTheDocument();
    expect(sent.some((call) => call.method === 'PATCH')).toBe(false);
  });

  it('queues a co-purchase run', async () => {
    const user = userEvent.setup();
    const sent = render();
    await user.click(await screen.findByRole('button', { name: 'Run now' }));
    await waitFor(() => {
      expect(sent.some((call) => call.method === 'POST')).toBe(true);
    });
  });

  it('is read-only without merchandising:write', async () => {
    render(['merchandising:read']);
    const weights = await screen.findByRole('region', { name: 'Blend weights' });
    expect(within(weights).getByLabelText('Manual')).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Run now' })).toBeNull();
  });
});
