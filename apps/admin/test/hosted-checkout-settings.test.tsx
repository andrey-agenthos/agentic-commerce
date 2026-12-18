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
    expect(accent.find((pair) => pair.fg === 'accent' && pair.bg === 'background')?.passes).toBe(
      false,
    );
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
