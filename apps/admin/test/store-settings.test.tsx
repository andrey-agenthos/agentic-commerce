import { storeSettingsGet, type StoreSettings } from '@commerce/contracts';
import { screen, waitFor, within } from '@testing-library/react';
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
const NUMBERING = '/demo/webshop/production/settings/numbering';

describe('store settings screens', () => {
  it('shows the settings and saves a change with the version it read', async () => {
    const user = userEvent.setup();
    const { sent } = render(GENERAL, ['settings:read', 'settings:write']);
    const name = await screen.findByLabelText('Store name');
    expect(name).toHaveValue('Shop');
    await user.clear(name);
    await user.type(name, 'Better Shop');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(/^Saved/)).toBeInTheDocument();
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
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Not allowed')).toBeInTheDocument();
  });

  it('validates with the contract schema before sending', async () => {
    const user = userEvent.setup();
    const { sent } = render(GENERAL, ['settings:read', 'settings:write']);
    const email = await screen.findByLabelText('Support email');
    await user.type(email, 'not-an-email');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(email).toHaveAttribute('aria-invalid', 'true');
    });
    expect(sent).toHaveLength(0);
  });

  it('is read-only without settings:write', async () => {
    render(GENERAL, ['settings:read']);
    expect(await screen.findByLabelText('Store name')).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
  });

  it('shows the 403 page without settings:read', async () => {
    render(GENERAL, ['orders:read']);
    expect(await screen.findByText(/don't have access/)).toBeInTheDocument();
  });

  it('inserts a placeholder where the cursor is and previews the number as it is typed', async () => {
    const user = userEvent.setup();
    const { sent } = render(NUMBERING, ['settings:read', 'settings:write']);
    const section = await screen.findByRole('region', { name: 'Draft orders' });
    const format = within(section).getByLabelText('Format');
    expect(await within(section).findByText('D-1')).toBeInTheDocument();
    expect(within(section).getByText(/D-2, D-3/)).toBeInTheDocument();

    await user.clear(format);
    await user.type(format, 'D//');
    await user.keyboard('{ArrowLeft}');
    await user.click(within(section).getByRole('button', { name: /Channel code/ }));
    expect(format).toHaveValue('D/{channel_code}/');
    // Without the counting number the format cannot make different numbers.
    expect(format).toHaveAttribute('aria-invalid', 'true');
    await user.click(within(section).getByRole('button', { name: 'Insert Number, 4 digits' }));
    expect(format).toHaveValue('D/{channel_code}{seq:4}/');
    expect(within(section).getByText('D/WEB0001/')).toBeInTheDocument();
    expect(sent).toHaveLength(0);
  });

  it('shows where the page is and lets the user drop the changes', async () => {
    const user = userEvent.setup();
    const { sent } = render(GENERAL, ['settings:read', 'settings:write']);
    const name = await screen.findByLabelText('Store name');
    const crumbs = screen.getByRole('navigation', { name: 'Breadcrumbs' });
    expect(within(crumbs).getByRole('link', { name: 'Settings' })).toBeInTheDocument();
    await user.type(name, ' two');
    await user.click(screen.getByRole('button', { name: 'Discard' }));
    expect(name).toHaveValue('Shop');
    expect(sent).toHaveLength(0);
  });

  it('renders the retention and branding screens', async () => {
    const view = render('/demo/webshop/production/settings/data-retention', ['settings:read']);
    expect(await screen.findByLabelText('Abandoned checkouts')).toHaveValue(90);
    view.unmount();
    render('/demo/webshop/production/settings/branding', ['settings:read']);
    expect(await screen.findByLabelText('Accent colour')).toHaveValue('#2563EB');
  });
});
