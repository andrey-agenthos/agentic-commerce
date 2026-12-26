import { hostedCheckoutReadiness, hostedCheckoutSettingsGet } from '@commerce/contracts';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { renderDashboard } from './dashboard-fixture';
import {
  contrastRatio,
  effectiveColors,
  pairsOf,
  patchOf,
  valuesOf,
} from '../src/features/hosted-checkout';

/** F30.11 (MVP): Settings › Hosted checkout, branding and channels from the dashboard (§12.1). */

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
const PATH = '/demo/webshop/production/settings/checkout/hosted';
const NOW = '2026-12-18T09:00:00.000Z';

const CHANNEL = {
  channel_id: 'chn_pl_prod',
  channel_slug: 'pl',
  enabled: true,
  domain_id: null,
  host: 'http://localhost:3300',
  store_url: null,
  cart_url: null,
  confirmation_mode: 'hosted_page',
  success_url_template: null,
  allowed_return_origins: [],
  recovery_target: 'auto',
  version: 1,
  updated_at: NOW,
};

const THEME_COLORS = {
  background: '#FFFFFF',
  surface: '#F5F5F6',
  text: '#111827',
  muted_text: '#4B5563',
  accent: '#111827',
  accent_text: '#FFFFFF',
  error: '#B91C1C',
  header: '#111827',
  header_text: '#FFFFFF',
};

const SETTINGS = hostedCheckoutSettingsGet.output.parse({
  status: 'disabled',
  enabled_at: null,
  publishable_key_id: null,
  logo_asset_id: null,
  logo_height_px: 32,
  icon_asset_id: null,
  colors: {},
  font: 'system_sans',
  corner_style: 'rounded',
  header_alignment: 'center',
  notice: null,
  summary_on_mobile: 'collapsed',
  show_express_checkout: true,
  cart_permalinks_enabled: false,
  permalink_max_lines: 20,
  order_page_enabled: true,
  order_page_ttl_days: 90,
  translations: [],
  theme: {
    colors: THEME_COLORS,
    font: 'system_sans',
    corner_style: 'rounded',
    header_alignment: 'center',
    logo_asset_id: null,
    logo_height_px: 32,
    icon_asset_id: null,
  },
  warnings: [],
  channels: [CHANNEL],
  version: 3,
  updated_at: NOW,
});

const READINESS = hostedCheckoutReadiness.output.parse({
  ready: false,
  checks: [
    { key: 'store_legal_name', severity: 'blocking', passed: true, detail: null },
    { key: 'payment', severity: 'blocking', passed: false, detail: 'pl' },
    { key: 'logo', severity: 'warning', passed: false, detail: null },
  ],
});

type Call = { url: string; method: string; body: unknown };

function render(
  permissions: string[],
  calls: Call[],
  answer?: (call: Call) => Response | undefined,
) {
  return renderDashboard(PATH, {
    permissions,
    handle: (url, init) => {
      const method = init?.method ?? 'GET';
      const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined;
      const call = { url, method, body };
      calls.push(call);
      const custom = answer?.(call);
      if (custom) return custom;
      if (url.startsWith('/env/api/hosted-checkout/readiness')) return json(200, READINESS);
      if (url.startsWith('/env/api/hosted-checkout/settings')) {
        if (method === 'PATCH') {
          const patch = body as Record<string, unknown>;
          return json(200, { ...SETTINGS, ...patch, version: 4 });
        }
        return json(200, SETTINGS);
      }
      if (url.startsWith('/env/api/hosted-checkout/channels/chn_pl_prod')) {
        return json(200, { ...CHANNEL, ...(body as object), version: 2 });
      }
      return undefined;
    },
  });
}

describe('hosted checkout theme helpers', () => {
  it('computes WCAG ratios and the §8.8 pairs of a color', () => {
    expect(contrastRatio('#FFFFFF', '#000000')).toBe(21);
    expect(contrastRatio('#111827', '#FFFFFF')).toBeGreaterThan(4.5);
    const colors = effectiveColors({ accent: '#FFFF00' }, THEME_COLORS);
    expect(colors.accent).toBe('#FFFF00');
    expect(colors.text).toBe('#111827');
    const accent = pairsOf('accent', colors);
    expect(accent.map((pair) => [pair.fg, pair.passes])).toEqual([['accent_text', false]]);
    const header = pairsOf('header', colors);
    expect(header.map((pair) => [pair.fg, pair.passes])).toEqual([['header_text', true]]);
  });

  it('sends only explicit colors, so the rest keep inheriting the store branding', () => {
    const values = valuesOf(SETTINGS);
    values.colors.accent = '#e30613';
    values.colors.text = 'nonsense';
    values.notice = '  ';
    const patch = patchOf(values, 3);
    expect(patch.colors).toEqual({ accent: '#E30613' });
    expect(patch.notice).toBeNull();
    expect(patch.expected_version).toBe(3);
  });
});

describe('Settings › Hosted checkout', () => {
  it('shows the status, the readiness checks and keeps Enable off while a blocking check fails', async () => {
    render(['checkouts:read', 'checkouts:configure'], []);
    const status = await screen.findByTestId('hosted-status');
    expect(within(status).getByText('Disabled')).toBeTruthy();
    await screen.findByTestId('check-payment');
    expect(screen.getByText('A payment method in every channel')).toBeTruthy();
    const enable = screen.getByRole('button', { name: 'Enable hosted checkout' });
    expect((enable as HTMLButtonElement).disabled).toBe(true);
  });

  it('saves branding: an accent color, the font and the notice, with the version', async () => {
    const calls: Call[] = [];
    render(['checkouts:read', 'checkouts:configure'], calls);
    const accent = await screen.findByLabelText('Accent (buttons)');
    await userEvent.type(accent, '#E30613');
    await userEvent.type(screen.getByLabelText('Notice above the order summary'), 'Dostava 24h');
    expect(within(screen.getByTestId('branding-preview')).getByText('Dostava 24h')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByText('Hosted checkout settings saved');
    const patch = calls.find((call) => call.method === 'PATCH');
    expect(patch?.url).toBe('/env/api/hosted-checkout/settings');
    expect(patch?.body).toMatchObject({
      expected_version: 3,
      colors: { accent: '#E30613' },
      notice: 'Dostava 24h',
      font: 'system_sans',
    });
  });

  it('flags a low-contrast color before saving and shows CONTRAST_TOO_LOW from the API', async () => {
    const calls: Call[] = [];
    render(['checkouts:read', 'checkouts:configure'], calls, (call) =>
      call.method === 'PATCH'
        ? json(422, {
            errors: [
              {
                code: 'CONTRAST_TOO_LOW',
                field: 'accent_text/accent',
                message: 'low',
                message_key: 'x',
              },
            ],
            request_id: 'r',
            documentation_url: 'd',
          })
        : undefined,
    );
    await userEvent.type(await screen.findByLabelText('Text on accent'), '#151E2E');
    expect(screen.getByTestId('contrast-accent_text').textContent).toContain('against');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toContain('accent_text/accent');
    });
  });

  it('says that someone else changed the settings when the version is old', async () => {
    render(['checkouts:read', 'checkouts:configure'], [], (call) =>
      call.method === 'PATCH'
        ? json(409, {
            errors: [{ code: 'CONFLICT', message: 'Version mismatch.', message_key: 'x' }],
            request_id: 'r',
            documentation_url: 'd',
          })
        : undefined,
    );
    await userEvent.type(await screen.findByLabelText('Text on accent'), '#FFFFFF');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toContain('Someone else changed');
    });
  });

  it('saves a channel: redirect with a success URL and return origins', async () => {
    const calls: Call[] = [];
    render(['checkouts:read', 'checkouts:configure'], calls);
    const card = await screen.findByTestId('channel-pl');
    await userEvent.click(within(card).getByRole('radio', { name: 'Redirect to my page' }));
    await userEvent.type(
      within(card).getByLabelText('Thank-you page URL'),
      'https://shop.example/hvala',
    );
    await userEvent.type(
      within(card).getByLabelText('Other allowed return origins'),
      'https://a.example',
    );
    await userEvent.click(within(card).getByRole('button', { name: 'Save channel' }));
    await within(card).findByText('Channel settings saved');
    const post = calls.find((call) => call.url.startsWith('/env/api/hosted-checkout/channels/'));
    expect(post?.method).toBe('POST');
    // The channel is the path parameter of hosted_checkout_channel_settings.update.
    expect(post?.url).toBe('/env/api/hosted-checkout/channels/chn_pl_prod');
    expect(post?.body).toMatchObject({
      confirmation_mode: 'redirect',
      success_url_template: 'https://shop.example/hvala',
      allowed_return_origins: ['https://a.example'],
      expected_version: 1,
    });
  });

  it('is read-only without checkouts:configure', async () => {
    render(['checkouts:read'], []);
    await screen.findByTestId('hosted-status');
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Enable hosted checkout' })).toBeNull();
  });
});

const LOCALE = (locale: string, is_default: boolean, name: string) => ({
  locale,
  is_default,
  display_name: null,
  effective_name: name,
  native_name: name,
  fallback_locale: null,
  is_active: true,
  text_direction: 'ltr',
  sort_order: 0,
  used_by_channels: [],
  coverage: null,
  created_at: NOW,
  updated_at: NOW,
});

const VARIANT = {
  id: 'var_1',
  product_id: 'prd_1',
  sku: 'SHIRT-M',
  name: 'M',
  display_name: 'Linen shirt · M',
  sort_order: 0,
  is_default: true,
  selection_signature: null,
  gtin: null,
  gtin_format: null,
  isbn: null,
  isbn13: null,
  mpn: null,
  weight_grams: null,
  effective_weight_grams: '0',
  dimensions_mm: { length: null, width: null, height: null },
  track_inventory: true,
  quantity_limits: { min_per_order: 1, max_per_order: null, increment: 1, max_per_customer: null },
  preorder: { enabled: false, end_at: null, global_threshold: null, ships_on: null },
  is_shipping_required: null,
  is_open_amount: false,
  external_reference: null,
  deleted_at: null,
  channel_listings: [],
  media: [],
  thumbnail: null,
  attributes: [],
  metadata: {},
  private_metadata: {},
  version: 1,
  created_at: NOW,
  updated_at: NOW,
};

describe('notice translations and the link builder (F30 §5.2, §12.3)', () => {
  it('saves the notice of another language', async () => {
    const calls: Call[] = [];
    render(['checkouts:read', 'checkouts:configure', 'settings:read'], calls, (call) => {
      if (call.url.startsWith('/env/api/environment-locale'))
        return json(200, {
          items: [LOCALE('en', true, 'English'), LOCALE('bs', false, 'Bosnian')],
        });
      if (call.url.startsWith('/env/api/hosted-checkout/settings/translations/'))
        return json(200, { locale: 'bs', notice: 'Dostava 24h', updated_at: NOW });
      return undefined;
    });
    await userEvent.click(await screen.findByRole('button', { name: 'Translations (0)' }));
    await userEvent.type(await screen.findByLabelText('Bosnian'), 'Dostava 24h');
    await userEvent.click(screen.getByRole('button', { name: 'Save translation' }));
    await waitFor(() => {
      const put = calls.find((call) => call.method === 'PUT');
      expect(put?.url).toBe('/env/api/hosted-checkout/settings/translations/bs');
      expect(put?.body).toMatchObject({ notice: 'Dostava 24h' });
    });
  });

  it('builds a cart link with a code and lists its warnings', async () => {
    const calls: Call[] = [];
    renderDashboard(`${PATH}/links`, {
      permissions: ['checkouts:read', 'products:read'],
      handle: (url, init) => {
        const method = init?.method ?? 'GET';
        const body =
          typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined;
        calls.push({ url, method, body });
        if (url.startsWith('/env/api/hosted-checkout/settings'))
          return json(200, { ...SETTINGS, cart_permalinks_enabled: true });
        if (url.startsWith('/env/api/variant'))
          return json(200, {
            items: [VARIANT],
            total_count: 1,
            page_info: {
              has_next_page: false,
              has_previous_page: false,
              start_cursor: null,
              end_cursor: null,
            },
          });
        if (url.startsWith('/env/api/hosted-checkout/permalink'))
          return json(200, {
            url: 'http://localhost:3300/env_1/cart/pl?items=var_1:2&code=ZIMA',
            html_snippet: '<a href="#">Buy now</a>',
            warnings: [{ code: 'VARIANT_NOT_PURCHASABLE', ref: 'var_1' }],
          });
        return undefined;
      },
    });
    await userEvent.type(await screen.findByRole('combobox', { name: 'Add a product' }), 'lin');
    await userEvent.click(await screen.findByRole('option', { name: /Linen shirt/ }));
    const quantity = screen.getByLabelText('Quantity of Linen shirt · M');
    await userEvent.tripleClick(quantity);
    await userEvent.keyboard('2');
    await userEvent.type(screen.getByLabelText(/Discount or gift code/), 'ZIMA');
    await userEvent.click(screen.getByRole('button', { name: 'Create link' }));
    expect(
      await screen.findByDisplayValue(
        'http://localhost:3300/env_1/cart/pl?items=var_1:2&code=ZIMA',
      ),
    ).toBeTruthy();
    expect(screen.getByText(/cannot be bought in this channel/)).toBeTruthy();
    const build = calls.find((call) => call.url.startsWith('/env/api/hosted-checkout/permalink'));
    expect(build?.body).toMatchObject({
      channel_id: 'chn_pl_prod',
      items: [{ variant_id: 'var_1', quantity: 2 }],
      code: 'ZIMA',
    });
  });
});
