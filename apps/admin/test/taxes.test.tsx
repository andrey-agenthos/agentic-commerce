import { taxClassList, taxRateList } from '@commerce/contracts';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { CHANNEL } from './channel-fixture';
import { renderDashboard } from './dashboard-fixture';

const usage = { product_types: 0, products: 2, shipping_methods: 0 };
const base = {
  description: null,
  tax_app_codes: {},
  sort_order: 0,
  external_reference: null,
  usage,
  version: 1,
  metadata: {},
  created_at: '2026-12-01T00:00:00.000Z',
  updated_at: '2026-12-01T00:00:00.000Z',
};
const CLASSES = taxClassList.output.parse({
  items: [
    {
      ...base,
      id: 'txc_a',
      name: 'Standard',
      code: 'standard',
      rate_category: 'standard',
      is_default: true,
    },
    {
      ...base,
      id: 'txc_b',
      name: 'Reduced',
      code: 'reduced',
      rate_category: 'reduced',
      is_default: false,
    },
  ],
});
const RATES = taxRateList.output.parse({
  items: [
    {
      tax_class_id: null,
      country_code: 'BA',
      subdivision_code: null,
      rate: '17.0000',
      label: 'PDV',
      jurisdiction_name: null,
      valid_from: null,
      valid_until: null,
      source: 'eu_reference',
      reference_version: '2026-12',
    },
  ],
});

const CHANNELS = {
  items: [CHANNEL],
  page_info: {
    has_next_page: false,
    has_previous_page: false,
    start_cursor: null,
    end_cursor: null,
  },
};
const SIMULATION = {
  status: 'ok',
  source: 'flat_rates',
  is_estimate: false,
  currency: 'BAM',
  lines: [
    {
      id: 'line_1',
      total_net: '100.00',
      total_gross: '117.00',
      tax_amount: '17.00',
      tax_rate: '17.0000',
      unit_net: '100.00',
      unit_gross: '117.00',
      tax_class_id: 'txc_a',
      tax_class_name: 'Standard',
      tax_country: 'BA',
      tax_subdivision: null,
      tax_scheme: 'domestic',
      tax_breakdown: {
        source: 'flat_rates',
        provider: null,
        scheme: 'domestic',
        country: 'BA',
        subdivision: null,
        tax_class: { id: 'txc_a', name: 'Standard', rate_category: 'standard' },
        rate: '17.0000',
        jurisdictions: [],
        taxable_amount: '100.00',
        tax_amount: '17.00',
        currency: 'BAM',
        exemption: null,
        reverse_charge: null,
        components: null,
        calculated_at: '2026-12-02T10:00:00.000Z',
      },
    },
  ],
  shipping: null,
  totals: { net: '100.00', tax: '17.00', gross: '117.00' },
  summary: [],
  warnings: [],
  trace: [],
};

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

function render(permissions: string[], path = '/demo/webshop/production/settings/taxes') {
  const sent: { url: string; body: Record<string, unknown> }[] = [];
  renderDashboard(path, {
    permissions,
    handle: (url, init) => {
      if (url.includes('/tax-class/list')) return json(200, CLASSES);
      if (url.includes('/tax-rate/list')) return json(200, RATES);
      if (url.includes('/tax/simulate')) {
        const call = JSON.parse((init?.body as string | undefined) ?? '{}') as Record<
          string,
          unknown
        >;
        sent.push({ url, body: call });
        return json(200, SIMULATION);
      }
      if (url.includes('/channel')) return json(200, CHANNELS);
      if (init?.method && init.method !== 'GET') {
        sent.push({
          url,
          body: JSON.parse((init.body as string | undefined) ?? '{}') as Record<string, unknown>,
        });
        return json(200, {
          written: 1,
          skipped: 0,
          reference_version: '2026-12',
          fallbacks: [],
          items: [],
        });
      }
      return undefined;
    },
  });
  return sent;
}

describe('taxes screen (F12 §12.4)', () => {
  it('lists the classes with usage and the default badge', async () => {
    render(['taxes:read']);
    expect(await screen.findAllByText('Reduced')).toHaveLength(2);
    expect(screen.getByText('Default')).toBeInTheDocument();
    expect(screen.getAllByText(/2 products/)).toHaveLength(2);
    expect(screen.queryByRole('button', { name: 'Create tax class' })).toBeNull();
  });

  it('shows the rates matrix and saves an edited cell (§12.3)', async () => {
    const user = userEvent.setup();
    const sent = render(
      ['taxes:read', 'taxes:write'],
      '/demo/webshop/production/settings/taxes?tab=rates',
    );
    const cell = await screen.findByLabelText('BA Default rate');
    expect(cell).toHaveValue('17');
    expect(screen.getByText('EU ref')).toBeInTheDocument();
    await user.clear(cell);
    await user.type(cell, '18');
    await user.tab();
    await screen.findByLabelText('BA Default rate');
    expect(sent.find((item) => item.url.endsWith('/tax-rate/upsert'))?.body).toEqual({
      items: [{ tax_class_id: null, country_code: 'BA', rate: '18' }],
    });
  });

  it('simulates a calculation and shows the scheme and totals (§12.7)', async () => {
    const user = userEvent.setup();
    const sent = render(
      ['taxes:read', 'channels:read'],
      '/demo/webshop/production/settings/taxes?tab=simulator',
    );
    await user.click(await screen.findByRole('combobox', { name: 'Channel' }));
    await user.click(await screen.findByRole('option', { name: 'Bosnia shop' }));
    await user.type(screen.getByLabelText('Country'), 'ba');
    await user.type(screen.getByLabelText('Total 1'), '117.00');
    await user.click(screen.getByRole('button', { name: 'Calculate' }));
    expect(await screen.findByText('Domestic')).toBeInTheDocument();
    expect(screen.getAllByText('17.00').length).toBeGreaterThan(0);
    expect(sent.find((item) => item.url.includes('/tax/simulate'))?.body).toMatchObject({
      channel_id: 'chn_1',
      address: { country: 'BA' },
      lines: [{ total: '117.00', quantity: 1 }],
    });
  });
});
