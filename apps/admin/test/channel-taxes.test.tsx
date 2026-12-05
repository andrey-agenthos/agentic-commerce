import { channelTaxConfigGet } from '@commerce/contracts';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { CHANNEL } from './channel-fixture';
import { renderDashboard } from './dashboard-fixture';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
const DETAIL = '/demo/webshop/production/settings/channels/chn_1?tab=taxes';

const CONFIG = channelTaxConfigGet.output.parse({
  channel_id: 'chn_1',
  charge_taxes: true,
  prices_entered_with_tax: true,
  display_gross_prices: true,
  gross_price_basis: 'stable_gross',
  zero_rated_gross_handling: 'remove_reference_tax',
  strategy: 'flat_rates',
  tax_app_id: null,
  tax_integration_connection_id: null,
  tax_app_failure_policy: null,
  shipping_tax_mode: null,
  reverse_charge_enabled: null,
  country_exceptions: [],
  version: 1,
  updated_at: '2026-12-01T00:00:00.000Z',
  effective_by_country: [
    {
      country: 'BA',
      charge_taxes: true,
      strategy: 'flat_rates',
      display_gross_prices: true,
      shipping_tax_mode: 'tax_class',
      tax_app_failure_policy: 'block',
      reverse_charge_enabled: false,
      standard_rate: '17.0000',
      has_exception: false,
    },
  ],
});

function render(permissions: string[], needsConversion = false) {
  const sent: Record<string, unknown>[] = [];
  renderDashboard(DETAIL, {
    permissions,
    handle: (url, init) => {
      if (url.includes('/tax-config')) {
        if (init?.method === 'PATCH') {
          const body = JSON.parse(init.body as string) as Record<string, unknown>;
          sent.push(body);
          if (needsConversion && body['price_conversion'] === undefined) {
            return json(409, {
              errors: [
                {
                  code: 'PRICE_CONVERSION_REQUIRED',
                  message: 'Choose',
                  message_key: 'x',
                  field: 'price_conversion',
                },
              ],
              request_id: 'r',
              documentation_url: 'd',
            });
          }
          return json(200, { ...CONFIG, ...body, version: 2, bulk_operation_id: null });
        }
        return json(200, CONFIG);
      }
      if (url.includes('/tax-app/available')) return json(200, { items: [] });
      if (url.startsWith('/env/api/channel')) return json(200, CHANNEL);
      return undefined;
    },
  });
  return sent;
}

describe('channel Taxes tab (F12 §12.4)', () => {
  it('shows the settings and the effective rate per country', async () => {
    render(['channels:read', 'taxes:read']);
    expect(await screen.findByText('17.0000 %')).toBeInTheDocument();
    expect(screen.getByLabelText('Charge taxes')).toBeChecked();
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
  });

  it('saves with the version, and asks how to convert prices when the mode switches', async () => {
    const user = userEvent.setup();
    const sent = render(['channels:read', 'channels:write', 'taxes:read', 'taxes:write'], true);
    await user.click(await screen.findByLabelText('Prices are entered with tax (gross)'));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByText('Existing prices change meaning');
    await user.click(screen.getByRole('button', { name: 'Convert at the default country rate' }));
    await screen.findByRole('button', { name: 'Save' });
    expect(sent.at(-1)).toMatchObject({
      prices_entered_with_tax: false,
      price_conversion: 'convert_at_default_country_rate',
      expected_version: 1,
    });
  });
});
