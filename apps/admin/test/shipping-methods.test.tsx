import { screen, waitFor } from '@testing-library/react';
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

const ZONE = {
  id: 'shz_1',
  name: 'Poland domestic',
  description: null,
  is_default: false,
  is_active: true,
  external_reference: null,
  countries: [
    {
      country: 'PL',
      subdivision_codes: [],
      postal_include: [],
      postal_exclude: [],
      specificity: 1,
    },
  ],
  warehouse_ids: [],
  channel_ids: ['chn_pl_prod'],
  method_count: 2,
  methods: [
    {
      id: 'shm_1',
      name: 'Courier',
      fulfillment_type: 'ship_to_address',
      rate_type: 'weight_based',
      is_active: true,
    },
    {
      id: 'shm_2',
      name: 'Locker',
      fulfillment_type: 'pickup_point',
      rate_type: 'flat',
      is_active: true,
    },
  ],
  warnings: [],
  metadata: {},
  private_metadata: {},
  version: 1,
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-01T00:00:00.000Z',
};

const METHOD = {
  id: 'shm_1',
  shipping_zone_id: 'shz_1',
  name: 'Courier',
  internal_name: null,
  description: null,
  fulfillment_type: 'ship_to_address',
  rate_type: 'weight_based',
  carrier_account_id: null,
  carrier_service_code: null,
  pickup_point_provider: null,
  pickup_point_types: [],
  external_app_id: null,
  min_weight_grams: null,
  max_weight_grams: null,
  max_parcel: { length_mm: null, width_mm: null, height_mm: null },
  max_parcels: null,
  use_dimensional_weight: false,
  dim_divisor: null,
  processing_days_override: null,
  cutoff_time_override: null,
  transit_days_min: null,
  transit_days_max: null,
  delivery_weekdays: [],
  use_carrier_estimate: false,
  tax_class_id: null,
  requires_phone: false,
  allows_cash_on_delivery: false,
  is_active: true,
  sort: 0,
  rate_config: {},
  local_delivery_config: null,
  label_defaults: {},
  external_reference: null,
  channel_listings: [
    {
      channel_id: 'chn_pl_prod',
      currency: 'PLN',
      price: null,
      additional_item: null,
      min_order_value: null,
      max_order_value: null,
      free_above: null,
      handling_fee: null,
      fallback_price: null,
      is_enabled: true,
    },
  ],
  tiers: [
    {
      id: 'tier_1',
      channel_id: 'chn_pl_prod',
      basis: 'weight',
      min_value: '0',
      max_value: '5000',
      destination_country: null,
      destination_subdivision: null,
      destination_postal_pattern: null,
      price: '10.00',
      per_unit_amount: null,
      per_unit_size: null,
      currency: 'PLN',
      sort: 0,
    },
  ],
  postal_rules: [],
  excluded_product_count: 0,
  translations: [],
  metadata: {},
  private_metadata: {},
  version: 2,
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-01T00:00:00.000Z',
};

const LIVE_METHOD = {
  ...METHOD,
  id: 'shm_live',
  name: 'InPost live',
  rate_type: 'carrier_calculated',
  carrier_account_id: 'cra_1',
  carrier_service_code: 'inpost_courier_standard',
  rate_config: { markup_percent: '10', rounding: 'up_to_99' },
  tiers: [],
  channel_listings: [{ ...METHOD.channel_listings[0], fallback_price: '25.00' }],
};

const CARRIER = {
  id: 'cra_1',
  name: 'InPost rates',
  carrier: 'inpost',
  integration_connection_id: 'con_1',
  app_id: null,
  mode: 'test',
  account_number: null,
  is_active: true,
  capabilities: {
    rates: true,
    labels: true,
    multi_parcel: false,
    void: false,
    return_labels: false,
    tracking_webhook: false,
    tracking_poll: false,
    pickup_points: false,
    pickup_points_sync: false,
    cod: false,
    insurance: false,
    label_formats: ['pdf'],
  },
  default_label_format: 'pdf',
  default_label_size: 'a6',
  sender_address_source: 'warehouse',
  custom_sender_address: null,
  dim_divisor: 5000,
  tracking_poll_interval_minutes: 120,
  rate_cache_ttl_seconds: 600,
  health_status: 'ok',
  last_health_check_at: null,
  last_error: null,
  method_count: 1,
  pickup_point_provider: null,
  metadata: {},
  version: 1,
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-01T00:00:00.000Z',
  services: [
    {
      code: 'inpost_courier_standard',
      name: 'Kurier InPost',
      enabled: true,
      fulfillment_type: 'ship_to_address',
      supports_cod: false,
      supports_insurance: false,
      supports_return: false,
    },
  ],
};

const SIMULATION = {
  channel_id: 'chn_pl_prod',
  currency: 'PLN',
  requires_shipping: true,
  zone_ids: ['shz_1'],
  default_zone_used: false,
  no_zone: false,
  methods: [
    {
      method_id: 'shm_1',
      zone_id: 'shz_1',
      zone_name: 'Poland domestic',
      name: 'Courier',
      fulfillment_type: 'ship_to_address',
      rate_type: 'flat',
      offered: true,
      reason_code: null,
      reason_details: null,
      price: { amount: '0.00', currency: 'PLN' },
      original_price: { amount: '12.00', currency: 'PLN' },
      is_free_by_threshold: true,
      is_estimated_price: false,
      estimate: null,
      packing: {
        parcel_count: 2,
        parcels: [
          {
            package_id: 'pkg_1',
            package_name: 'Box M',
            outer_mm: ['410.00', '310.00', '210.00'],
            gross_weight_grams: '3200.000',
            volumetric_weight_grams: null,
            items: [{ variant_id: 'var_1', quantity: 2 }],
            dimensions_unknown: false,
          },
          {
            package_id: null,
            package_name: null,
            outer_mm: null,
            gross_weight_grams: '800.000',
            volumetric_weight_grams: null,
            items: [{ variant_id: 'var_2', quantity: 1 }],
            dimensions_unknown: true,
          },
        ],
        actual_weight_grams: '3800.000',
        billable_weight_grams: '4000.000',
        tare_weight_grams: '200.000',
        dimensions_unknown: true,
        error: null,
      },
    },
    {
      method_id: 'shm_2',
      zone_id: 'shz_1',
      zone_name: 'Poland domestic',
      name: 'Locker',
      fulfillment_type: 'pickup_point',
      rate_type: 'flat',
      offered: false,
      reason_code: 'POSTAL_EXCLUDED',
      reason_details: null,
      price: null,
      original_price: null,
      is_free_by_threshold: false,
      is_estimated_price: false,
      estimate: null,
      packing: null,
    },
  ],
  options: [],
  packing: {
    actual_weight_grams: '500',
    billable_weight_grams: '500',
    unit_count: 1,
    line_count: 1,
    dimensions_unknown: false,
    subtotal: '100.00',
  },
};

type Sent = { method: string; url: string; body: Record<string, unknown> };

function render(
  path: string,
  permissions: string[],
  onWrite?: (sent: Sent) => Response | undefined,
) {
  const sent: Sent[] = [];
  const view = renderDashboard(path, {
    permissions,
    handle: (url, init) => {
      const write = init?.method && init.method !== 'GET';
      if (
        write &&
        (url.startsWith('/env/api/shipping-method') || url.startsWith('/env/api/delivery'))
      ) {
        const body = JSON.parse((init.body as string | undefined) ?? '{}') as Record<
          string,
          unknown
        >;
        const record = { method: init.method as string, url, body };
        sent.push(record);
        if (url.startsWith('/env/api/delivery')) return json(200, SIMULATION);
        return (
          onWrite?.(record) ??
          json(200, { ...METHOD, id: 'shm_9', name: body['name'] ?? METHOD.name })
        );
      }
      if (url.startsWith('/env/api/shipping-method/shm_1')) return json(200, METHOD);
      if (url.startsWith('/env/api/shipping-method/shm_live')) return json(200, LIVE_METHOD);
      if (url.startsWith('/env/api/carrier-account'))
        return json(200, { items: [CARRIER], ...PAGE });
      if (url.startsWith('/env/api/shipping-zone/shz_1')) return json(200, ZONE);
      if (url.startsWith('/env/api/shipping-zone')) return json(200, { items: [ZONE], ...PAGE });
      if (url.startsWith('/env/api/country-subdivision')) return json(200, { items: [] });
      if (url.startsWith('/env/api/country')) return json(200, { items: COUNTRIES });
      if (url.startsWith('/env/api/warehouse')) return json(200, { items: [], ...PAGE });
      return undefined;
    },
  });
  return { ...view, sent };
}

const country = (code: string, name: string, continent: string, eu: boolean) => ({
  code,
  alpha3: code,
  numeric_code: '000',
  name,
  continent,
  is_eu_member: eu,
  is_eu_vat_territory: eu,
  vat_excluded_subdivisions: [],
  vat_prefix: null,
  default_currency: null,
  phone_prefix: null,
  address_format: '',
  address_latin_format: null,
  required_fields: [],
  uppercase_fields: [],
  postal_code_regex: null,
  postal_code_examples: code === 'PL' ? ['00-001', '02-495'] : [],
  postal_code_normalization: {},
  postal_code_label: 'Postal code',
  subdivision_label: 'Region',
  city_label: 'City',
  requires_postal_code: true,
  requires_subdivision: false,
  is_active: true,
  data_version: '1',
});
const COUNTRIES = [country('PL', 'Poland', 'EU', true)];

const BASE = '/demo/webshop/production/settings/shipping';
const WRITE = ['shipping:read', 'shipping:write', 'shipping:delete', 'channels:read'];

describe('method editor', () => {
  it('renders the method with its channel listing, tiers and restrictions', async () => {
    render(`${BASE}/zones/shz_1/methods/shm_1`, WRITE);
    expect(await screen.findByRole('heading', { name: 'Courier' })).toBeTruthy();
    expect(screen.getByLabelText('Method name')).toHaveValue('Courier');
    expect(screen.getByRole('region', { name: 'Pricing by channel' })).toBeTruthy();
    expect(screen.getByRole('region', { name: 'Rate tiers' })).toBeTruthy();
    expect(screen.getByLabelText('To, row 1')).toHaveValue('5000');
    expect(screen.getByRole('region', { name: 'Restrictions' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Delete method' })).toBeTruthy();
  });

  it('creates a flat method with its channel listing', async () => {
    const user = userEvent.setup();
    const { sent } = render(`${BASE}/zones/shz_1/methods/new`, WRITE);
    await user.type(await screen.findByLabelText('Method name'), 'Standard');
    await user.click(screen.getByRole('switch', { name: 'Offer in Poland' }));
    await user.type(screen.getByLabelText('Price (Poland)'), '12.50');
    await user.click(screen.getByRole('button', { name: 'Create' }));
    await waitFor(() => {
      expect(sent).toHaveLength(1);
    });
    expect(sent[0]?.method).toBe('POST');
    expect(sent[0]?.body).toMatchObject({
      shipping_zone_id: 'shz_1',
      name: 'Standard',
      fulfillment_type: 'ship_to_address',
      rate_type: 'flat',
      channel_listings: [{ channel_id: 'chn_pl_prod', price: '12.50', is_enabled: true }],
    });
  });

  it('shows a TIER_OVERLAP error from the server in the user language', async () => {
    const user = userEvent.setup();
    render(`${BASE}/zones/shz_1/methods/shm_1`, WRITE, (sent) =>
      sent.url.includes('set-tiers') || sent.url.includes('tiers')
        ? json(422, {
            errors: [
              {
                code: 'TIER_OVERLAP',
                message: 'overlap',
                message_key: 'x',
                field: 'tiers[1]',
                details: { other_index: 0 },
              },
            ],
            request_id: 'r',
            documentation_url: 'd',
          })
        : undefined,
    );
    const price = await screen.findByLabelText('Price, row 1');
    await user.clear(price);
    await user.type(price, '11.00');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    const alerts = await screen.findAllByRole('alert');
    expect(alerts.map((alert) => alert.textContent).join(' ')).toContain(
      'Ranges overlap: row 2 and row 1 in channel "Poland".',
    );
  });

  it('blocks overlapping tiers before they are sent', async () => {
    const user = userEvent.setup();
    const { sent } = render(`${BASE}/zones/shz_1/methods/shm_1`, WRITE);
    await user.click(await screen.findByRole('button', { name: /Add tier/ }));
    await user.type(screen.getByLabelText('From, row 2'), '1000');
    await user.type(screen.getByLabelText('Price, row 2'), '9');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect((await screen.findAllByText(/Ranges overlap: row 2 and row 1/)).length).toBeGreaterThan(
      0,
    );
    expect(sent).toHaveLength(0);
  });
});

describe('live carrier rates (F17.8)', () => {
  it('edits markup and rounding of a carrier_calculated method', async () => {
    const user = userEvent.setup();
    const { sent } = render(`${BASE}/zones/shz_1/methods/shm_live`, WRITE, () =>
      json(200, LIVE_METHOD),
    );
    expect(await screen.findByRole('region', { name: 'Live carrier rates' })).toBeTruthy();
    expect((await screen.findAllByText('InPost rates')).length).toBeGreaterThan(0);
    const markup = screen.getByLabelText('Markup (%)');
    expect(markup).toHaveValue('10');
    await user.clear(markup);
    await user.type(markup, '12');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(sent.length).toBeGreaterThan(0);
    });
    expect(sent[0]?.body).toMatchObject({
      rate_config: { markup_percent: '12', rounding: 'up_to_99', on_failure: 'fallback_price' },
    });
  });

  it('asks for a fallback price before saving', async () => {
    const user = userEvent.setup();
    const { sent } = render(`${BASE}/zones/shz_1/methods/shm_live`, WRITE);
    const fallback = await screen.findByLabelText('Fallback price (Poland)');
    await user.clear(fallback);
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(
      (await screen.findAllByText(/Enter a fallback price, or hide the method/)).length,
    ).toBeGreaterThan(0);
    expect(sent).toHaveLength(0);
  });
});

describe('app delivery methods (F17.6)', () => {
  it('creates an external_app method with its app and cache', async () => {
    const user = userEvent.setup();
    const { sent } = render(`${BASE}/zones/shz_1/methods/new`, WRITE);
    await user.type(await screen.findByLabelText('Method name'), 'Same-day');
    await user.click(screen.getByRole('combobox', { name: 'Rate type' }));
    await user.click(await screen.findByRole('option', { name: 'App' }));
    expect(await screen.findByRole('region', { name: 'App delivery methods' })).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Create' }));
    expect((await screen.findAllByText(/Enter the id of the app/)).length).toBeGreaterThan(0);
    expect(sent).toHaveLength(0);
    await user.type(screen.getByLabelText('App id'), 'app_42');
    await user.type(screen.getByLabelText('Keep the last answer for (seconds)'), '120');
    await user.click(screen.getByRole('switch', { name: 'Offer in Poland' }));
    await user.click(screen.getByRole('button', { name: 'Create' }));
    await waitFor(() => {
      expect(sent).toHaveLength(1);
    });
    expect(sent[0]?.body).toMatchObject({
      rate_type: 'external_app',
      external_app_id: 'app_42',
      rate_config: { cache_ttl_seconds: 120 },
    });
  });
});

describe('zone methods card', () => {
  it('links to the editor, offers Add method and reorders with the arrows', async () => {
    const user = userEvent.setup();
    const { sent } = render(`${BASE}/zones/shz_1`, WRITE, () => json(200, { method_ids: [] }));
    expect(await screen.findByRole('link', { name: 'Edit Courier' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Add method' })).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Move Courier down' }));
    await waitFor(() => {
      expect(sent).toHaveLength(1);
    });
    expect(sent[0]?.body).toMatchObject({ zone_id: 'shz_1', method_ids: ['shm_2', 'shm_1'] });
  });
});

describe('test shipping', () => {
  it('shows offered methods with the original price and refused ones with a reason', async () => {
    const user = userEvent.setup();
    const { sent } = render(`${BASE}/test`, WRITE);
    await user.click(await screen.findByLabelText('Destination country'));
    await user.click(await screen.findByRole('option', { name: /Poland/ }));
    await user.type(screen.getByLabelText('Postal code'), '00-001');
    await user.type(screen.getByLabelText('Variant id, row 1'), 'var_1');
    await user.click(screen.getByRole('button', { name: 'Run test' }));
    expect(await screen.findByText('Not offered')).toBeTruthy();
    // F17.5: the packing of each method (parcels, billable weight, packages)
    expect(screen.getByText('2 parcels, billable 4,000 g')).toBeTruthy();
    expect(screen.getByText('Box M and no package')).toBeTruthy();
    expect(screen.getAllByText('Offered')).toHaveLength(2);
    expect(screen.getByText('The postal code is excluded by a rule.')).toBeTruthy();
    expect(screen.getByText('Free above the threshold')).toBeTruthy();
    expect(screen.getByText(/12/, { selector: 's' })).toBeTruthy();
    expect(sent[0]?.body).toMatchObject({
      channel_id: 'chn_pl_prod',
      destination: { country: 'PL', postal_code: '00-001' },
      lines: [{ variant_id: 'var_1', quantity: 1 }],
    });
  });
});
