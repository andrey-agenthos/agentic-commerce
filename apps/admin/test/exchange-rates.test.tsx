import { exchangeRateList, exchangeRateSettingsGet } from '@commerce/contracts';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { renderDashboard } from './dashboard-fixture';

const SETTINGS = exchangeRateSettingsGet.output.parse({
  provider: 'ecb',
  connection_id: null,
  base_currency: 'EUR',
  sync_schedule: 'daily',
  sync_time_local: '16:30',
  pairs: [['EUR', 'PLN']],
  derive_inverse: true,
  derive_cross_via_base: true,
});
const LIST = exchangeRateList.output.parse({
  items: [
    {
      base_currency: 'EUR',
      quote_currency: 'PLN',
      rate: '5.0000000000',
      source: 'manual',
      provider: null,
      effective_from: '2026-12-03T00:00:00.000Z',
      effective_on: '2026-12-03',
      fetched_at: null,
      note: 'jump',
      anomaly: true,
      created_at: '2026-12-03T00:00:00.000Z',
    },
  ],
});

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
const PATH = '/demo/webshop/production/settings/exchange-rates';

function render(permissions: string[]) {
  const sent: { method: string; url: string; body: Record<string, unknown> }[] = [];
  const view = renderDashboard(PATH, {
    permissions,
    handle: (url, init) => {
      if (!url.startsWith('/env/api/exchange-rate')) return undefined;
      if (init?.method && init.method !== 'GET') {
        sent.push({
          method: init.method,
          url,
          body: init.body ? (JSON.parse(init.body as string) as Record<string, unknown>) : {},
        });
        if (url.endsWith('/sync')) return json(200, { job_id: 'j', inserted: 2, anomalies: 1 });
        if (url.endsWith('/settings')) return json(200, SETTINGS);
        return json(200, { ok: true, ...LIST.items[0] });
      }
      return json(200, url.includes('/settings') ? SETTINGS : LIST);
    },
  });
  return { ...view, sent };
}

describe('exchange rates screen (F05 §12.9)', () => {
  it('shows the settings, the rates and the anomaly flag', async () => {
    render(['settings:read']);
    expect(await screen.findByDisplayValue('EUR/PLN')).toBeDisabled();
    const row = screen.getByText('5.0000000000').closest('tr') as HTMLElement;
    expect(within(row).getByText('Jump over 10%')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Sync now' })).toBeNull();
  });

  it('saves settings, adds a rate and syncs', async () => {
    const user = userEvent.setup();
    const { sent } = render(['settings:read', 'settings:write']);
    const pairs = await screen.findByLabelText(/Currency pairs/);
    await user.clear(pairs);
    await user.type(pairs, 'EUR/PLN, EUR/USD');
    await user.click(screen.getByRole('button', { name: 'Save settings' }));
    expect(await screen.findByText('Saved')).toBeInTheDocument();
    expect(sent[0]?.body['pairs']).toEqual([
      ['EUR', 'PLN'],
      ['EUR', 'USD'],
    ]);

    await user.click(screen.getByRole('button', { name: 'Sync now' }));
    expect(await screen.findByText('2 new rates, 1 flagged')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Add manual rate' }));
    await user.type(screen.getByLabelText('Base currency', { selector: '#xr-new-base' }), 'eur');
    await user.type(screen.getByLabelText('Quote currency'), 'usd');
    await user.type(screen.getByLabelText('Rate'), '1.1');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByRole('button', { name: 'Add manual rate' });
    const created = sent.find((call) => call.url.endsWith('/exchange-rate'));
    expect(created?.body).toMatchObject({ base: 'EUR', quote: 'USD', rate: '1.1' });
  });
});
