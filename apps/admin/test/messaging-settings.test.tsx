import {
  messagingChannelConfigList,
  senderIdentityList,
  subscriptionTopicList,
  automationSettingsGet,
} from '@commerce/contracts';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { renderDashboard } from './dashboard-fixture';

const STAMP = '2026-12-01T10:00:00.000Z';
const PAGE = {
  has_next_page: false,
  has_previous_page: false,
  start_cursor: null,
  end_cursor: null,
};
const CONFIGS = messagingChannelConfigList.output.parse({
  items: [
    {
      id: 'mcc_1',
      channel: 'email',
      provider: 'ses',
      integration_connection_id: 'con_1',
      name: 'SES – all',
      purpose: 'all',
      is_default: true,
      status: 'error',
      health: { last_error: 'Bad key.' },
      rate_limit_per_second: '14.00',
      daily_quota: null,
      settings: {},
      tracking_domain: 'click.shop.ba',
      tracking_domain_status: 'pending',
      tracking_domain_target: 't.platform.test',
      sms_settings: null,
      version: 1,
      created_at: STAMP,
      updated_at: STAMP,
    },
  ],
  page_info: PAGE,
});
const SENDERS = senderIdentityList.output.parse({
  items: [
    {
      id: 'sid_1',
      channel: 'email',
      channel_config_id: 'mcc_1',
      from_email: 'hello@shop.ba',
      from_name: 'Shop',
      reply_to_email: null,
      domain: 'shop.ba',
      dns_records: [
        {
          type: 'CNAME',
          host: 'k1._domainkey.shop.ba',
          value: 'k1.dkim.amazonses.com',
          purpose: 'dkim',
          required: true,
          status: 'failed',
          last_checked_at: STAMP,
        },
      ],
      verification_status: 'degraded',
      dmarc_policy: 'quarantine',
      last_checked_at: STAMP,
      sms_sender: null,
      sms_sender_type: null,
      viber_sender_name: null,
      viber_service_id: null,
      countries: [],
      is_default: true,
      channel_ids: [],
      version: 2,
      created_at: STAMP,
      updated_at: STAMP,
    },
  ],
  page_info: PAGE,
});

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
const PATH = '/demo/webshop/production/settings/messaging';

function render(permissions: string[], path = PATH) {
  const sent: { method: string; url: string }[] = [];
  const view = renderDashboard(path, {
    permissions,
    handle: (url, init) => {
      const isConfig = url.startsWith('/env/api/messaging-channel-config');
      const isSender = url.startsWith('/env/api/sender-identity');
      const isTracking = url.startsWith('/env/api/tracking-domain');
      if (!isConfig && !isSender && !isTracking) return undefined;
      if (init?.method && init.method !== 'GET') {
        sent.push({ method: init.method, url });
        if (url.endsWith('/test')) {
          return json(200, {
            ok: false,
            error: { code: 'AUTH_FAILED', message: 'Bad key.' },
            config: CONFIGS.items[0],
          });
        }
        if (isTracking) return json(200, { tracking_domain: null, status: null, target: null });
        return json(200, isSender ? SENDERS.items[0] : CONFIGS.items[0]);
      }
      return json(200, isSender ? SENDERS : CONFIGS);
    },
  });
  return { ...view, sent };
}

describe('messaging settings (F19 §12.14)', () => {
  it('shows providers per channel with health and tracking domain, read-only for readers', async () => {
    render(['messages:read']);
    const email = await screen.findByRole('region', { name: 'Email' });
    expect(within(email).getByText('SES – all')).toBeInTheDocument();
    expect(within(email).getByText('Error')).toBeInTheDocument();
    expect(within(email).getByText('Last error: Bad key.')).toBeInTheDocument();
    expect(within(email).getByText('Waiting for DNS')).toBeInTheDocument();
    const sms = screen.getByRole('region', { name: 'SMS' });
    expect(within(sms).getByText('No sending service for this channel.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add service' })).toBeNull();
  });

  it('tests a provider and shows the provider error', async () => {
    const user = userEvent.setup();
    const { sent } = render(['messages:read', 'messages:configure']);
    const email = await screen.findByRole('region', { name: 'Email' });
    await user.click(within(email).getByRole('button', { name: 'Test' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Bad key.');
    expect(sent.at(-1)?.url).toContain('/messaging-channel-config/mcc_1/test');
  });

  it('opens a sender with its DNS records and checks it now (AC-F19-52 view)', async () => {
    const user = userEvent.setup();
    const { sent } = render(['messages:read', 'messages:configure'], `${PATH}?tab=senders`);
    await user.click(await screen.findByRole('button', { name: 'hello@shop.ba' }));
    const sheet = await screen.findByRole('dialog');
    expect(within(sheet).getByText('k1._domainkey.shop.ba')).toBeInTheDocument();
    expect(within(sheet).getByText('Missing')).toBeInTheDocument();
    expect(within(sheet).getAllByText('Needs attention').length).toBeGreaterThan(0);
    await user.click(within(sheet).getByRole('button', { name: 'Check now' }));
    await screen.findByRole('dialog');
    expect(sent.at(-1)).toMatchObject({ method: 'POST' });
    expect(sent.at(-1)?.url).toContain('/sender-identity/sid_1/verify');
  });
});

const TOPIC = (key: string, name: string, sort: number, extra: Record<string, unknown> = {}) => ({
  id: `stp_${key}`,
  key,
  name,
  description: null,
  channels: ['email'],
  default_status: 'opted_in',
  is_public: true,
  requires_double_opt_in: false,
  sort,
  status: 'active',
  is_system: true,
  translations: [],
  version: 1,
  created_at: STAMP,
  updated_at: STAMP,
  ...extra,
});
const TOPICS = subscriptionTopicList.output.parse({
  items: [
    TOPIC('newsletter', 'Newsletter', 0),
    TOPIC('vip', 'VIP offers', 1, { is_system: false, requires_double_opt_in: true }),
  ],
  page_info: PAGE,
});
const SETTINGS = automationSettingsGet.output.parse({
  tracking_consent_mode: 'required',
  event_retention_days: 395,
  message_body_retention_days: 30,
  auto_register_events: true,
  auto_register_attributes: false,
  bot_filtering_enabled: true,
  auto_capture: { enabled: true, events: {} },
  tracking_health_thresholds: {
    order_session_link_pct: 70,
    min_daily_sessions: 20,
    schema_mismatch_pct: 5,
  },
  attribution_click_window_hours: 120,
  attribution_open_window_hours: 24,
  attribution_event: 'order_created',
  attribution_include_transactional: false,
  default_timezone_fallback: null,
  quiet_hours: {},
  send_time_default_hour: 10,
  sandbox_allowlist: { emails: [], domains: [], phones: [] },
  is_marketing_paused: false,
  link_tracking_default: true,
  open_tracking_default: true,
  utm_defaults: {},
  preference_center: {
    mode: 'hosted',
    headless_url: null,
    show_global_unsubscribe: true,
    logo_asset_id: null,
    accent_color: '#111111',
  },
  one_click_unsubscribe_scope: 'topic',
  double_opt_in: {},
  sunset_policy: { enabled: false, action: 'exclude_marketing' },
  profile_trait_settings: { rfm_window_days: 365, favorite_window_days: 365, engaged_days: 90 },
  reporting_currency: null,
  channel_locale_policy: {},
  template_variables: {},
  version: 1,
  updated_at: STAMP,
});

function renderTopics(permissions: string[]) {
  const sent: { method: string; url: string; body: unknown }[] = [];
  renderDashboard(`${PATH}?tab=topics`, {
    permissions,
    handle: (url, init) => {
      const isTopic = url.startsWith('/env/api/subscription-topic');
      const isSettings = url.startsWith('/env/api/automation-settings');
      if (url.startsWith('/env/api/messaging-channel-config')) return json(200, CONFIGS);
      if (!isTopic && !isSettings) return undefined;
      if (init?.method && init.method !== 'GET') {
        sent.push({
          method: init.method,
          url,
          body: typeof init.body === 'string' ? JSON.parse(init.body) : null,
        });
        if (url.endsWith('/reorder')) return json(200, { items: TOPICS.items });
        return json(200, isTopic ? TOPICS.items[1] : SETTINGS);
      }
      return json(200, isTopic ? TOPICS : SETTINGS);
    },
  });
  return { sent };
}

describe('topics & preference center (F19.8 §12.14)', () => {
  it('lists topics with their flags, read-only for readers', async () => {
    renderTopics(['messages:read']);
    expect(await screen.findByText('VIP offers')).toBeInTheDocument();
    expect(screen.getByText('Confirmed by email')).toBeInTheDocument();
    expect(screen.getAllByText('Built in')).toHaveLength(1);
    expect(screen.queryByRole('button', { name: 'Add type' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Save page settings' })).toBeNull();
  });

  it('reorders, archives and creates topics', async () => {
    const user = userEvent.setup();
    const { sent } = renderTopics(['messages:read', 'messages:configure']);
    await user.click(await screen.findByRole('button', { name: 'Move VIP offers up' }));
    await waitFor(() => {
      expect(sent.at(-1)).toMatchObject({ body: { ids: ['stp_vip', 'stp_newsletter'] } });
    });
    await user.click(screen.getAllByRole('button', { name: 'Archive' })[1] as HTMLElement);
    const confirm = await screen.findByRole('dialog');
    await user.click(within(confirm).getByRole('button', { name: 'Archive' }));
    await waitFor(() => {
      expect(sent.at(-1)?.url).toContain('/subscription-topic/stp_vip/archive');
    });

    await user.click(screen.getByRole('button', { name: 'Add type' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText(/Short code/), 'back_soon');
    await user.type(within(dialog).getByLabelText('Name'), 'Back soon');
    await user.click(within(dialog).getByRole('button', { name: 'Save type' }));
    await waitFor(() => {
      expect(sent.at(-1)).toMatchObject({
        method: 'POST',
        body: { key: 'back_soon', name: 'Back soon', channels: ['email'] },
      });
    });
  });

  it('switches the preference center to a headless storefront', async () => {
    const user = userEvent.setup();
    const { sent } = renderTopics(['messages:read', 'messages:configure']);
    const section = await screen.findByRole('region', { name: 'Preferences page' });
    await user.click(
      within(section).getByRole('combobox', { name: 'Where customers change what they receive' }),
    );
    await user.click(await screen.findByRole('option', { name: 'My own website' }));
    await user.type(
      await within(section).findByLabelText(/Address of my preferences page/),
      'https://shop.ba/preferences',
    );
    await user.click(within(section).getByRole('button', { name: 'Save page settings' }));
    await waitFor(() => {
      expect(sent.at(-1)).toMatchObject({
        method: 'PATCH',
        body: {
          preference_center: { mode: 'headless', headless_url: 'https://shop.ba/preferences' },
        },
      });
    });
  });
});
