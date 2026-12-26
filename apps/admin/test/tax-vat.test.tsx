import { VatValidationSchema, type VatValidation } from '@commerce/contracts';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { renderDashboard } from './dashboard-fixture';
import { json } from './products-fixture';
import { CLASSES, CONFIGURATION, countryDetail, COUNTRIES } from './taxes-fixture';

const validation = (extra: Partial<VatValidation> = {}): VatValidation =>
  VatValidationSchema.parse({
    id: 'vnv_1',
    vat_id: 'SI12345678',
    country_prefix: 'SI',
    status: 'valid',
    source: 'vies',
    registered_name: 'Primjer d.o.o.',
    registered_address: 'Ljubljana',
    consultation_number: 'WAPIAAAA1',
    requester_vat_id: null,
    note: null,
    checked_at: '2026-12-20T10:00:00.000Z',
    expires_at: '2027-01-19T10:00:00.000Z',
    cached: false,
    ...extra,
  });

type Call = { path: string; body: Record<string, unknown> };

function render(permissions: string[]) {
  const calls: Call[] = [];
  const history = [validation()];
  renderDashboard('/demo/webshop/production/settings/taxes?tab=vat', {
    permissions,
    handle: (url, init) => {
      const route = url.replace('/env/api', '').split('?')[0] ?? '';
      const body = JSON.parse((init?.body as string | undefined) ?? '{}') as Call['body'];
      if (route === '/tax-configuration') {
        if ((init?.method ?? 'GET') === 'GET') return json(200, CONFIGURATION);
        calls.push({ path: route, body });
        return json(200, { ...CONFIGURATION, version: 5 });
      }
      if (route === '/vat/validate') {
        calls.push({ path: route, body });
        return json(200, history[0]);
      }
      if (route === '/vat/override') {
        calls.push({ path: route, body });
        history.unshift(
          validation({
            id: 'vnv_2',
            status: 'invalid',
            source: 'manual',
            note: String(body['note']),
            consultation_number: null,
          }),
        );
        return json(200, history[0]);
      }
      if (route === '/vat/history') return json(200, { items: history });
      if (route === '/tax-class/list') return json(200, CLASSES);
      if (route === '/tax-rate/list') return json(200, { items: [] });
      if (route === '/country') return json(200, COUNTRIES);
      if (route.startsWith('/country/')) return json(200, countryDetail(route.slice(9)));
      return undefined;
    },
  });
  return calls;
}

describe('VAT settings (F12 §12.6)', () => {
  it('saves a registration and the OSS country, and asks for what is missing first', async () => {
    const user = userEvent.setup();
    const calls = render(['taxes:read', 'taxes:write']);
    await user.click(await screen.findByRole('switch', { name: 'Registered for OSS' }));
    await user.click(screen.getByRole('button', { name: 'Add registration' }));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(/Every registration needs a country/)).toBeInTheDocument();
    expect(screen.getByText('Choose the country of the registration.')).toBeInTheDocument();
    expect(calls).toHaveLength(0);

    await user.click(screen.getByRole('combobox', { name: 'Country of the OSS registration' }));
    // Only EU members can be the member state of identification.
    expect(screen.queryByRole('option', { name: 'United States' })).toBeNull();
    await user.click(await screen.findByRole('option', { name: 'Croatia' }));
    await user.click(screen.getByRole('combobox', { name: 'Country' }));
    await user.click(await screen.findByRole('option', { name: 'Slovenia (SI)' }));
    await user.type(screen.getByLabelText('VAT ID'), 'SI12345678');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(calls[0]?.body).toMatchObject({
        oss_registered: true,
        oss_member_state: 'HR',
        vat_registrations: [{ country: 'SI', vat_id: 'SI12345678' }],
        expected_version: 4,
      });
    });
    expect(await screen.findByText('VAT settings saved')).toBeInTheDocument();
  });

  it('refuses a cache time out of range and hides the VIES settings without reverse charge', async () => {
    const user = userEvent.setup();
    const calls = render(['taxes:read', 'taxes:write']);
    const days = await screen.findByLabelText('Keep a valid answer for');
    await user.clear(days);
    await user.type(days, '400');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(calls).toHaveLength(0);
    await user.click(screen.getByRole('switch', { name: 'Reverse charge' }));
    expect(screen.queryByLabelText('Keep a valid answer for')).toBeNull();
  });

  it('does not offer the checkout block that has no effect yet', async () => {
    const user = userEvent.setup();
    render(['taxes:read', 'taxes:write']);
    await user.click(await screen.findByRole('combobox', { name: 'When VIES does not answer' }));
    expect(await screen.findByRole('option', { name: 'Charge VAT' })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: /checkout finish/ })).toBeNull();
  });

  it('checks a VAT ID and lets staff set the result with a note', async () => {
    const user = userEvent.setup();
    const calls = render(['taxes:read', 'taxes:exempt']);
    await user.type(await screen.findByLabelText('VAT ID with the country prefix'), 'si 12345678');
    await user.click(screen.getByRole('button', { name: 'Check' }));
    expect(await screen.findByText('Primjer d.o.o.')).toBeInTheDocument();
    expect(screen.getByText('WAPIAAAA1')).toBeInTheDocument();
    expect(calls[0]).toEqual({ path: '/vat/validate', body: { vat_id: 'si 12345678' } });

    await user.click(screen.getByRole('button', { name: 'Set by hand' }));
    const dialog = await screen.findByRole('dialog', { name: 'Set the result by hand' });
    await user.click(within(dialog).getByRole('radio', { name: 'Not valid' }));
    await user.type(within(dialog).getByLabelText('How you checked it'), 'Phone call');
    await user.click(within(dialog).getByRole('button', { name: 'Save result' }));
    expect(await screen.findByText('Phone call')).toBeInTheDocument();
    expect(calls.at(-1)?.body).toEqual({
      vat_id: 'SI12345678',
      status: 'invalid',
      note: 'Phone call',
    });
    const history = await screen.findByRole('list', { name: 'All checks of this VAT ID' });
    expect(within(history).getAllByRole('listitem')).toHaveLength(2);
  });

  it('shows the settings read-only without write access', async () => {
    render(['taxes:read']);
    expect(await screen.findByRole('switch', { name: 'Reverse charge' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Add registration' })).toBeNull();
  });
});
