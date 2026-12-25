import { ApiRequestError } from '@commerce/api-client';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import {
  TILES,
  countriesPayload,
  localizeZoneError,
  zoneIssues,
  zoneToValues,
  type CountryRowValues,
} from '../src/features/shipping';
import { toCsv } from '../src/shared/csv';
import { formatMessage } from '../src/shared/i18n';
import { renderDashboard } from './dashboard-fixture';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

const PAGE = {
  page_info: {
    has_next_page: false,
    has_previous_page: false,
    start_cursor: null,
    end_cursor: null,
  },
  total_count: 2,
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
    {
      country: 'DE',
      subdivision_codes: [],
      postal_include: ['10*'],
      postal_exclude: [],
      specificity: 3,
    },
  ],
  warehouse_ids: ['wh_1'],
  channel_ids: ['chn_pl_prod'],
  method_count: 1,
  methods: [
    {
      id: 'shm_1',
      name: 'InPost Paczkomat',
      fulfillment_type: 'pickup_point',
      rate_type: 'flat',
      is_active: true,
    },
  ],
  warnings: [{ code: 'ZONE_COUNTRIES_NOT_IN_CHANNEL', channel_id: 'chn_pl_prod' }],
  metadata: {},
  private_metadata: {},
  version: 3,
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-02T00:00:00.000Z',
};

const REST = {
  ...ZONE,
  id: 'shz_2',
  name: 'Rest of world',
  is_default: true,
  is_active: false,
  countries: [],
  warehouse_ids: [],
  channel_ids: [],
  method_count: 0,
  methods: [],
  warnings: [],
};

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

const COUNTRIES = [
  country('PL', 'Poland', 'EU', true),
  country('DE', 'Germany', 'EU', true),
  country('US', 'United States', 'NA', false),
];

const COVERAGE = {
  channel_id: 'chn_pl_prod',
  countries: [
    {
      country: 'PL',
      zone_ids: ['shz_1'],
      zones: [{ id: 'shz_1', name: 'Poland domestic', specificity: 1 }],
      default_used: false,
      default_zone_id: null,
      warehouse_count: 1,
      method_count: 1,
      warnings: [],
    },
    {
      country: 'DE',
      zone_ids: [],
      zones: [],
      default_used: false,
      default_zone_id: null,
      warehouse_count: 0,
      method_count: 0,
      warnings: ['NOT_COVERED', 'NO_WAREHOUSE'],
    },
  ],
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
      if (init?.method && init.method !== 'GET' && url.startsWith('/env/api/shipping-zone')) {
        const body = JSON.parse((init.body as string | undefined) ?? '{}') as Record<
          string,
          unknown
        >;
        const record = { method: init.method, url, body };
        sent.push(record);
        return (
          onWrite?.(record) ??
          json(200, {
            ...ZONE,
            name: typeof body['name'] === 'string' ? body['name'] : ZONE.name,
            id: init.method === 'POST' ? 'shz_3' : ZONE.id,
            version: 4,
          })
        );
      }
      if (url.startsWith('/env/api/shipping-zone-coverage/')) return json(200, COVERAGE);
      if (url.startsWith('/env/api/shipping-zone/shz_1')) return json(200, ZONE);
      if (url.startsWith('/env/api/shipping-zone'))
        return json(200, { items: [ZONE, REST], ...PAGE });
      if (url.startsWith('/env/api/country-subdivision')) return json(200, { items: [] });
      if (url.startsWith('/env/api/country')) return json(200, { items: COUNTRIES });
      if (url.startsWith('/env/api/warehouse')) return json(200, { items: [], ...PAGE });
      return undefined;
    },
  });
  return { ...view, sent };
}

const BASE = '/demo/webshop/production/settings/shipping';
const WRITE = ['shipping:read', 'shipping:write', 'shipping:delete', 'channels:read'];

describe('shipping zones list', () => {
  it('lists zones with badges, countries, a red warehouse count and the method count', async () => {
    render(BASE, WRITE);
    expect(await screen.findByText('Poland domestic')).toBeTruthy();
    expect(screen.getByText('Default')).toBeTruthy();
    expect(screen.getByText('Inactive')).toBeTruthy();
    expect(screen.getByRole('img', { name: 'Restricted by regions or postal codes' })).toBeTruthy();
    expect(screen.getByRole('img', { name: 'No warehouse ships to this zone' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Create zone' })).toBeTruthy();
  });

  it('opens the coverage report from its tab, with its gaps and warnings', async () => {
    const user = userEvent.setup();
    render(BASE, WRITE);
    await screen.findByText('Poland domestic');
    const tabs = screen.getByRole('tablist', { name: 'Pages of this area' });
    await user.click(within(tabs).getByRole('tab', { name: 'Coverage' }));
    expect(await screen.findByRole('heading', { name: 'Coverage report' })).toBeTruthy();
    expect(await screen.findByText('Not covered by any zone')).toBeTruthy();
    expect(screen.getByText('No warehouse can ship here')).toBeTruthy();
    expect(screen.getByText('Poland domestic · Country')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Export CSV' })).toBeTruthy();
  });
});

describe('zone page', () => {
  it('opens a zone with its countries, specificity, channel warning and methods', async () => {
    render(`${BASE}/zones/shz_1`, WRITE);
    expect(await screen.findByRole('heading', { name: 'Poland domestic' })).toBeTruthy();
    expect(screen.getByLabelText('Zone name')).toHaveValue('Poland domestic');
    expect(screen.getAllByText('Postal codes').length).toBeGreaterThan(0);
    expect(screen.getByText('No zone country is sold in this channel')).toBeTruthy();
    expect(screen.getByText('InPost Paczkomat')).toBeTruthy();
    expect(screen.getByText('Pickup point')).toBeTruthy();
  });

  it('replaces the Countries card by an info box for the default zone', async () => {
    const user = userEvent.setup();
    render(`${BASE}/zones/shz_1`, WRITE);
    await screen.findByRole('heading', { name: 'Poland domestic' });
    expect(screen.getByRole('region', { name: 'Countries' })).toBeTruthy();
    await user.click(screen.getByRole('switch', { name: 'Default zone (rest of world)' }));
    expect(screen.queryByRole('region', { name: 'Countries' })).toBeNull();
    expect(screen.getByRole('note')).toHaveTextContent(
      'Covers all countries of the assigned channels',
    );
  });

  it('shows a zone overlap with the zone and channel from the server details', async () => {
    const user = userEvent.setup();
    const { sent } = render(`${BASE}/zones/shz_1`, WRITE, () =>
      json(422, {
        errors: [
          {
            code: 'ZONE_OVERLAP',
            message: 'overlap',
            message_key: 'x',
            field: 'countries',
            details: {
              country: 'DE',
              other_zone_name: 'EU',
              other_zone_id: 'shz_9',
              channel_id: 'chn_pl_prod',
              specificity: 1,
            },
          },
        ],
        request_id: 'r',
        documentation_url: 'd',
      }),
    );
    const name = await screen.findByLabelText('Zone name');
    await user.type(name, ' 2');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    const alerts = await screen.findAllByRole('alert');
    expect(alerts.map((alert) => alert.textContent).join(' ')).toContain(
      'Germany is already covered by zone "EU" in channel "Poland". Restrict by postal codes or remove it from one zone.',
    );
    expect(sent[0]?.body).toMatchObject({ name: 'Poland domestic 2', expected_version: 3 });
  });

  it('is read-only without shipping:write', async () => {
    render(`${BASE}/zones/shz_1`, ['shipping:read']);
    expect(await screen.findByRole('heading', { name: 'Poland domestic' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Delete zone' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Duplicate' })).toBeNull();
  });
});

describe('create zone', () => {
  it('validates postal patterns inline and keeps an invalid zone from being sent', async () => {
    const user = userEvent.setup();
    const { sent } = render(`${BASE}/zones/new`, WRITE);
    await user.type(await screen.findByLabelText('Zone name'), 'Poland');
    await user.click(await screen.findByRole('button', { name: 'Toggle Poland' }));
    await user.click(screen.getByRole('button', { name: 'Edit Poland' }));
    await user.click(screen.getByRole('radio', { name: 'Postal codes' }));
    expect(screen.getByText(/Examples for Poland: 00-001, 02-495/)).toBeTruthy();
    await user.type(screen.getByLabelText('Add an include pattern'), '80000..9{Enter}');
    expect(
      await screen.findByText(/Invalid range: both ends must have the same length\./),
    ).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Create' }));
    await waitFor(() => {
      expect(screen.getAllByText(/Invalid range/).length).toBeGreaterThan(0);
    });
    expect(sent).toHaveLength(0);
  });

  it('creates a zone from the countries and channels chosen', async () => {
    const user = userEvent.setup();
    const { sent } = render(`${BASE}/zones/new`, WRITE);
    await user.type(await screen.findByLabelText('Zone name'), 'Poland');
    await user.click(await screen.findByRole('button', { name: 'Toggle Poland' }));
    await user.click(screen.getByRole('checkbox', { name: /Poland/ }));
    await user.click(screen.getByRole('button', { name: 'Create' }));
    await waitFor(() => {
      expect(sent).toHaveLength(1);
    });
    expect(sent[0]?.method).toBe('POST');
    expect(sent[0]?.body).toMatchObject({
      name: 'Poland',
      countries: [{ country: 'PL' }],
      channel_ids: ['chn_pl_prod'],
    });
  });

  it('prefills the Rest of world template as a default zone without countries', async () => {
    render(`${BASE}/zones/new?template=world`, WRITE);
    expect(await screen.findByLabelText('Zone name')).toHaveValue('Rest of world');
    expect(screen.getByRole('switch', { name: 'Default zone (rest of world)' })).toBeChecked();
    expect(screen.queryByRole('region', { name: 'Countries' })).toBeNull();
  });
});

describe('zone helpers', () => {
  const row = (patch: Partial<CountryRowValues>): CountryRowValues => ({
    country: 'PL',
    scope: 'country',
    subdivision_codes: [],
    postal_include: [],
    postal_exclude: [],
    ...patch,
  });
  const t = (message: { source: string }, params?: Record<string, string | number>) =>
    formatMessage({ key: 'k', source: message.source }, params);

  it('sends only what the chosen scope keeps', () => {
    expect(
      countriesPayload([
        row({ scope: 'country', postal_include: ['00*'] }),
        row({
          country: 'DE',
          scope: 'regions',
          subdivision_codes: ['DE-BE'],
          postal_include: ['1*'],
        }),
        row({ country: 'FR', scope: 'postal', postal_include: ['75*'], postal_exclude: ['75001'] }),
      ]),
    ).toEqual([
      { country: 'PL' },
      { country: 'DE', subdivision_codes: ['DE-BE'] },
      { country: 'FR', postal_include: ['75*'], postal_exclude: ['75001'] },
    ]);
  });

  it('reports a missing name, no countries and each invalid pattern with its path', () => {
    const values = {
      ...zoneToValues(ZONE as never),
      name: ' ',
      countries: [row({ scope: 'postal', postal_include: ['10*', '9..1', 'a*b'] })],
    };
    const issues = zoneIssues(values, t);
    expect(issues.map((issue) => issue.name)).toEqual([
      'name',
      'countries.0.postal_include.1',
      'countries.0.postal_include.2',
    ]);
    expect(issues[1]?.message).toContain('Invalid range');
    expect(zoneIssues({ ...values, name: 'x', countries: [] }, t as never)[0]?.name).toBe(
      'countries',
    );
    expect(
      zoneIssues({ ...values, name: 'x', countries: [], is_default: true }, t as never),
    ).toEqual([]);
  });

  it('words ZONE_OVERLAP, DEFAULT_ZONE_CONFLICT and INVALID_POSTAL_PATTERN from their details', () => {
    const body = (code: string, details: Record<string, unknown>) =>
      new ApiRequestError(
        422,
        {
          errors: [{ code, message: 'server', message_key: 'x', details }],
          request_id: 'r',
          documentation_url: 'd',
        },
        'r',
      );
    const context = {
      t: t as never,
      countryName: (code: string) => code,
      channelName: () => 'EU – EUR',
    };
    expect(
      localizeZoneError(
        body('ZONE_OVERLAP', { country: 'DE', other_zone_name: 'EU', channel_id: 'chn_1' }),
        context,
      ).message,
    ).toBe(
      'DE is already covered by zone "EU" in channel "EU – EUR". Restrict by postal codes or remove it from one zone.',
    );
    expect(
      localizeZoneError(body('DEFAULT_ZONE_CONFLICT', { channel_id: 'chn_1' }), context).message,
    ).toContain('already has a default zone');
    expect(
      localizeZoneError(
        body('INVALID_POSTAL_PATTERN', { reason: 'range_order', pattern: '9..1' }),
        context,
      ).message,
    ).toContain('start must not be after the end');
  });
});

describe('map and csv', () => {
  it('has one tile per country code', () => {
    const codes = TILES.map((tile) => tile.code);
    expect(new Set(codes).size).toBe(codes.length);
    expect(codes.every((code) => /^[A-Z]{2}$/.test(code))).toBe(true);
    expect(codes).toContain('PL');
    const cells = TILES.map((tile) => `${String(tile.column)}:${String(tile.row)}`);
    expect(new Set(cells).size).toBe(cells.length);
  });

  it('writes RFC 4180 csv with quoted commas and quotes', () => {
    expect(
      toCsv([
        ['a', 'b,c'],
        ['say "hi"', ''],
      ]),
    ).toBe('a,"b,c"\r\n"say ""hi""",\r\n');
  });
});
