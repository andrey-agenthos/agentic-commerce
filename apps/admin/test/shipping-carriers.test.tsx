import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { renderDashboard } from './dashboard-fixture';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

const PAGE = {
  page_info: {
    has_next_page: false,
    has_previous_page: false,
    start_cursor: null,
    end_cursor: null,
  },
  total_count: 1,
  total_count_is_estimate: false,
};

const ACCOUNT = {
  id: 'cra_1',
  name: 'InPost main',
  carrier: 'inpost',
  integration_connection_id: 'con_1',
  app_id: null,
  mode: 'test',
  account_number: null,
  is_active: true,
  services: [
    {
      code: 'inpost_locker_standard',
      name: 'Paczkomat 24/7',
      enabled: true,
      fulfillment_type: 'pickup_point',
      supports_cod: true,
      supports_insurance: false,
      supports_return: true,
    },
    {
      code: 'inpost_courier_standard',
      name: 'Kurier InPost',
      enabled: false,
      fulfillment_type: 'ship_to_address',
      supports_cod: true,
      supports_insurance: false,
      supports_return: false,
    },
  ],
  capabilities: {
    rates: false,
    labels: true,
    multi_parcel: false,
    void: true,
    return_labels: false,
    tracking_webhook: true,
    tracking_poll: false,
    pickup_points: true,
    pickup_points_sync: true,
    cod: true,
    insurance: false,
    label_formats: ['pdf', 'zpl'],
  },
  default_label_format: 'pdf',
  default_label_size: 'a6',
  sender_address_source: 'warehouse',
  custom_sender_address: null,
  dim_divisor: 5000,
  tracking_poll_interval_minutes: 60,
  rate_cache_ttl_seconds: 300,
  health_status: 'ok',
  last_health_check_at: '2026-12-01T10:00:00Z',
  last_error: null,
  method_count: 2,
  pickup_point_provider: 'inpost',
  metadata: {},
  version: 3,
  created_at: '2026-12-01T10:00:00Z',
  updated_at: '2026-12-01T10:00:00Z',
};

const CONNECTION = {
  id: 'con_1',
  definition_key: 'inpost',
  definition_version: '1.0.0',
  name: 'InPost sandbox',
  category: 'shipping',
  status: 'active',
  status_reason: null,
  mode: 'test',
  channel_ids: null,
  app_id: null,
  credentials_hint: {},
  credentials_updated_at: '2026-12-01T10:00:00.000Z',
  credentials_expire_at: null,
  external_account: null,
  settings: {},
  enabled_capabilities: null,
  health: { status: 'healthy', message: null, checked_at: null },
  last_success_at: null,
  last_error: null,
  disabled_reason: null,
  connected_at: '2026-12-01T10:00:00.000Z',
  alert_muted_until: null,
  debug_logging_until: null,
  used_by: [],
  deleted_at: null,
  version: 1,
  created_at: '2026-12-01T10:00:00.000Z',
  updated_at: '2026-12-01T10:00:00.000Z',
};

const POINT = {
  id: 'inpost:WAW23M',
  provider: 'inpost',
  external_id: 'WAW23M',
  name: 'Paczkomat WAW23M',
  type: 'locker',
  address: {
    street_address_1: 'Marszałkowska 1',
    postal_code: '00-950',
    city: 'Warszawa',
    country: 'PL',
  },
  latitude: 52.2297,
  longitude: 21.0122,
  distance_km: 0.42,
  location_description: null,
  opening_hours: null,
  is_24_7: true,
  services: { cod: true },
  max_parcel: null,
  status: 'active',
};

type Sent = { method: string; url: string; body: Record<string, unknown> };

function render(path: string, permissions: string[]) {
  const sent: Sent[] = [];
  const searches: string[] = [];
  const view = renderDashboard(path, {
    permissions,
    handle: (url, init) => {
      if (init?.method && init.method !== 'GET' && url.startsWith('/env/api/carrier-account')) {
        const body = JSON.parse((init.body as string | undefined) ?? '{}') as Record<
          string,
          unknown
        >;
        sent.push({ method: init.method, url, body });
        if (url.endsWith('/sync-pickup-points')) {
          return json(200, {
            carrier_account_id: 'cra_1',
            provider: 'inpost',
            countries: ['PL'],
            upserted: 24810,
            removed: 12,
          });
        }
        if (url.endsWith('/test')) {
          return json(200, {
            ok: true,
            latency_ms: 42,
            error: null,
            health_status: 'ok',
            services: ACCOUNT.services,
          });
        }
        if (init.method === 'DELETE') {
          return json(409, {
            errors: [
              {
                code: 'DEPENDENCY',
                message: 'In use',
                details: { methods: [{ id: 'shm_1', name: 'Locker' }] },
              },
            ],
          });
        }
        return json(init.method === 'POST' ? 201 : 200, { ...ACCOUNT, version: 4 });
      }
      if (url.startsWith('/env/api/pickup-point/search')) {
        searches.push(url);
        return json(200, { center: { lat: 52.23, lng: 21.01 }, points: [POINT] });
      }
      if (url.startsWith('/env/api/carrier-account/cra_1')) return json(200, ACCOUNT);
      if (url.startsWith('/env/api/carrier-account'))
        return json(200, { items: [ACCOUNT], ...PAGE });
      if (url.startsWith('/env/api/integration-connection')) {
        return json(200, {
          items: [CONNECTION],
          ...PAGE,
        });
      }
      return undefined;
    },
  });
  return { ...view, sent, searches };
}

const BASE = '/demo/webshop/production/settings/shipping/carriers';
const WRITE = ['shipping:read', 'shipping:carriers', 'integrations:read'];

describe('carriers list (F17 §12.5)', () => {
  it('lists accounts with services, capabilities, health and the method count', async () => {
    render(BASE, WRITE);
    expect(await screen.findByText('InPost main')).toBeTruthy();
    expect(screen.getByText('1 of 2')).toBeTruthy();
    expect(screen.getByText('Pickup points')).toBeTruthy();
    expect(screen.getByText('Healthy')).toBeTruthy();
  });

  it('connects a carrier from an existing shipping connection', async () => {
    const user = userEvent.setup();
    const { sent } = render(BASE, WRITE);
    await screen.findByText('InPost main');
    await user.click(screen.getByRole('button', { name: 'Connect carrier' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(await within(dialog).findByRole('combobox', { name: 'Shipping connection' }));
    await user.click(await screen.findByRole('option', { name: 'InPost sandbox (inpost)' }));
    expect(within(dialog).getByLabelText('Account name')).toHaveValue('InPost sandbox');
    await user.click(within(dialog).getByRole('button', { name: 'Connect' }));
    await waitFor(() => {
      expect(sent.some((item) => item.method === 'POST')).toBe(true);
    });
    expect(sent[0]?.body).toEqual({ name: 'InPost sandbox', integration_connection_id: 'con_1' });
  });

  it('hides Connect without shipping:carriers', async () => {
    render(BASE, ['shipping:read']);
    await screen.findByText('InPost main');
    expect(screen.queryByRole('button', { name: 'Connect carrier' })).toBeNull();
  });
});

describe('carrier account page', () => {
  it('toggles a service, saves, tests and explains a blocked delete', async () => {
    const user = userEvent.setup();
    const { sent } = render(`${BASE}/cra_1`, WRITE);
    expect(await screen.findByRole('heading', { name: 'InPost main' })).toBeTruthy();
    await user.click(screen.getByRole('switch', { name: 'Enabled Kurier InPost' }));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(sent.some((item) => item.method === 'PATCH')).toBe(true);
    });
    expect(sent.find((item) => item.method === 'PATCH')?.body).toMatchObject({
      expected_version: 3,
      services: [{ code: 'inpost_courier_standard', enabled: true }],
    });
    await user.click(screen.getByRole('button', { name: 'Test connection' }));
    expect(await screen.findByText('The carrier accepted the credentials (42 ms).')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Delete' }));
    const confirm = await screen.findByRole('dialog');
    await user.click(within(confirm).getByRole('button', { name: 'Delete' }));
    expect(
      await screen.findByText(
        'Shipping methods still use this account: Locker. Detach them first.',
      ),
    ).toBeTruthy();
  });
});

describe('pickup points on the carrier page (F17 §12.9)', () => {
  it('syncs the directory and browses points with filters', async () => {
    const user = userEvent.setup();
    const { searches } = render(`${BASE}/cra_1`, WRITE);
    await screen.findByRole('heading', { name: 'InPost main' });
    await user.click(screen.getByRole('button', { name: 'Sync pickup points' }));
    expect(await screen.findByText('24,810 points loaded, 12 removed (PL).')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Browse pickup points' }));
    const dialog = await screen.findByRole('dialog');
    expect(
      within(dialog).getByText('Enter a postal code or city to find pickup points.'),
    ).toBeTruthy();
    await user.type(within(dialog).getByLabelText('Postal code or city'), '00-950');
    await user.click(within(dialog).getByRole('switch', { name: 'Open now' }));
    await user.click(within(dialog).getByRole('button', { name: 'Search' }));
    expect(await within(dialog).findByText('Paczkomat WAW23M')).toBeTruthy();
    expect(within(dialog).getByText('0.4 km')).toBeTruthy();
    expect(searches[0]).toContain('provider=inpost');
    expect(searches[0]).toContain('postal_code=00-950');
    expect(searches[0]).toContain('open_now=true');
  });
});
