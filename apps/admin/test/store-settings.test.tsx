import { storeSettingsGet, type StoreSettings } from '@commerce/contracts';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { renderDashboard } from './dashboard-fixture';

const SETTINGS = storeSettingsGet.output.parse({
  environment_id: 'env_prod',
  store_name: 'Shop',
  store_description: null,
  header_text: null,
  legal_name: null,
  legal_form: null,
  company_registration_number: null,
  registration_authority: null,
  share_capital_amount: null,
  share_capital_currency: null,
  vat_id: null,
  vat_id_validation_status: 'unvalidated',
  company_identifiers: [],
  legal_address: null,
  support_email: null,
  support_phone: null,
  support_url: null,
  support_hours: null,
  sender_name: null,
  reply_to_email: null,
  staff_alert_extra_recipients: [],
  timezone: 'UTC',
  default_country: 'DE',
  default_locale: 'en',
  weight_unit: 'kg',
  dimension_unit: 'cm',
  week_start: 1,
  fiscal_year_start_month: 1,
  number_formats: {
    order: { format: '{seq}', start: 1, reset: 'never', scope: 'environment' },
    draft_order: { format: 'D-{seq}', start: 1, reset: 'never', scope: 'environment' },
    invoice: { format: 'FV/{seq}/{mm}/{yyyy}', start: 1, reset: 'monthly', scope: 'environment' },
    credit_note: {
      format: 'KOR/{seq}/{mm}/{yyyy}',
      start: 1,
      reset: 'monthly',
      scope: 'environment',
    },
    return: { format: 'R-{seq:4}', start: 1, reset: 'never', scope: 'environment' },
    fulfillment: { format: '{order_number}-{seq}', start: 1, reset: 'per_order', scope: 'order' },
  },
  non_production_number_prefix: 'TEST-',
  logo_asset_id: null,
  logo_dark_asset_id: null,
  icon_asset_id: null,
  email_header_asset_id: null,
  brand_colors: {
    primary: '#111827',
    accent: '#2563EB',
    background: '#FFFFFF',
    text: '#111827',
    button_text: '#FFFFFF',
  },
  email_font: 'system_sans',
  email_footer_text: null,
  social_links: {},
  storefront_url: null,
  default_url_templates: {},
  legal_links: {},
  catalog_settings: {
    sku_required: false,
    track_inventory_default: true,
    omnibus_mode: 'eu',
    digital_max_downloads: 5,
    digital_url_valid_days: 30,
    digital_automatic_fulfillment: true,
  },
  address_settings: {
    validation_mode: 'warn',
    preserve_all_fields: false,
    autocomplete_connection_id: null,
  },
  data_retention: {
    abandoned_checkout_days: 90,
    guest_profile_inactivity_days: null,
    customer_inactivity_anonymize_days: null,
    order_pii_anonymize_after_days: null,
    tracked_event_days: 395,
    message_body_days: 90,
    staff_notification_days: 90,
    translation_job_item_days: 180,
    exchange_rate_history_days: null,
  },
  storefront_api_enabled: true,
  maintenance_message: null,
  exchange_rate_settings: {},
  translation_settings: {},
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-01T00:00:00.000Z',
  version: 3,
  metadata: {},
}) satisfies StoreSettings;

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

function render(path: string, permissions: string[]) {
  const sent: { method: string; body: Record<string, unknown> }[] = [];
  const view = renderDashboard(path, {
    permissions,
    handle: (url, init) => {
      if (!url.startsWith('/env/api/store-settings')) return undefined;
      if (url.startsWith('/env/api/store-settings/preview-number')) {
        return json(200, { example: 'D-1', next_value: 1 });
      }
      if (init?.method === 'PATCH') {
        const body = JSON.parse(init.body as string) as Record<string, unknown>;
        sent.push({ method: 'PATCH', body });
        if (body['store_name'] === 'Taken') {
          return json(422, {
            errors: [
              { code: 'INVALID', field: 'store_name', message: 'Not allowed', message_key: 'x' },
            ],
            request_id: 'r',
            documentation_url: 'd',
          });
        }
        return json(200, { ...SETTINGS, ...body, version: 4 });
      }
      return json(200, SETTINGS);
    },
  });
  return { ...view, sent };
}

const GENERAL = '/demo/webshop/production/settings/general';

describe('store settings screens', () => {
  it('shows the settings and saves a change with the version it read', async () => {
    const user = userEvent.setup();
    const { sent } = render(GENERAL, ['settings:read', 'settings:write']);
    const name = await screen.findByLabelText('Store name');
    expect(name).toHaveValue('Shop');
    await user.clear(name);
    await user.type(name, 'Better Shop');
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Saved');
    expect(sent[0]?.body).toMatchObject({
      store_name: 'Better Shop',
      expected_version: 3,
      support_email: null,
      week_start: 1,
    });
  });

  it('puts an API field error on the field', async () => {
    const user = userEvent.setup();
    render(GENERAL, ['settings:read', 'settings:write']);
    const name = await screen.findByLabelText('Store name');
    await user.clear(name);
    await user.type(name, 'Taken');
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByText('Not allowed')).toBeInTheDocument();
  });

  it('validates with the contract schema before sending', async () => {
    const user = userEvent.setup();
    const { sent } = render(GENERAL, ['settings:read', 'settings:write']);
    const email = await screen.findByLabelText('Support email');
    await user.type(email, 'not-an-email');
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => {
      expect(email).toHaveAttribute('aria-invalid', 'true');
    });
    expect(sent).toHaveLength(0);
  });

  it('is read-only without settings:write', async () => {
    render(GENERAL, ['settings:read']);
    expect(await screen.findByLabelText('Store name')).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Save changes' })).toBeNull();
  });

  it('shows the 403 page without settings:read', async () => {
    render(GENERAL, ['orders:read']);
    expect(await screen.findByText(/don't have access/)).toBeInTheDocument();
  });

  it('previews a number format', async () => {
    const user = userEvent.setup();
    render('/demo/webshop/production/settings/numbering', ['settings:read', 'settings:write']);
    await screen.findByRole('heading', { name: 'Numbering' });
    const [first] = screen.getAllByRole('button', { name: 'Preview' });
    await user.click(first as HTMLElement);
    expect(await screen.findByText('Next number: D-1')).toBeInTheDocument();
  });

  it('renders the retention and branding screens', async () => {
    const view = render('/demo/webshop/production/settings/data-retention', ['settings:read']);
    expect(await screen.findByLabelText('Abandoned checkouts (days)')).toHaveValue(90);
    view.unmount();
    render('/demo/webshop/production/settings/branding', ['settings:read']);
    expect(await screen.findByLabelText('Accent colour')).toHaveValue('#2563EB');
  });
});
