import {
  analyticsDeliverability,
  analyticsMessagingOverview,
  automationSettingsGet,
  messageList,
} from '@commerce/contracts';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { renderDashboard } from './dashboard-fixture';

const BASE = '/demo/webshop/production';
const STAMP = '2026-12-01T10:00:00.000Z';
const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });

const MESSAGES = messageList.output.parse({
  items: [
    {
      id: 'msg_1',
      channel: 'email',
      message_class: 'marketing',
      audience: 'customer',
      customer_id: 'cus_1',
      to_address: 'a***@shop.ba',
      source_type: 'broadcast',
      journey_id: null,
      node_id: null,
      broadcast_id: 'brd_1',
      notification_key: null,
      ab_variant_key: null,
      template_id: 'tpl_1',
      locale: 'bs',
      sender_identity_id: null,
      channel_config_id: null,
      topic_id: null,
      subject: 'Winter sale',
      status: 'dropped',
      drop_reason: 'no_consent',
      scheduled_for: null,
      queued_at: STAMP,
      sent_at: null,
      delivered_at: null,
      first_opened_at: null,
      first_human_opened_at: null,
      first_clicked_at: null,
      open_count: 0,
      click_count: 0,
      unsubscribed_at: null,
      complained_at: null,
      bounced_at: null,
      converted_at: null,
      provider_message_id: null,
      sms_segments: null,
      attempts: 0,
      error_code: null,
      error_message: null,
      is_test: false,
      created_at: STAMP,
    },
  ],
  page_info: {
    has_next_page: false,
    has_previous_page: false,
    start_cursor: null,
    end_cursor: null,
  },
});

const counters = {
  queued: 100,
  sent: 100,
  delivered: 98,
  dropped: 0,
  bounced: 2,
  failed: 0,
  opened_unique: 40,
  opened_human_unique: 30,
  clicked_unique: 10,
  complained: 0,
  unsubscribed: 1,
};
const OVERVIEW = analyticsMessagingOverview.output.parse({
  totals: counters,
  rates: {
    delivery: 0.98,
    open_human: 0.3,
    open_all: 0.4,
    click: 0.1,
    bounce: 0.02,
    complaint: 0,
    unsubscribe: 0.01,
  },
  series: [],
});
const REPORT = analyticsDeliverability.output.parse({
  by_provider: [],
  top_bounce_codes: [{ code: '5.1.1', count: 2 }],
  suppressions_added: [{ reason: 'hard_bounce', count: 2 }],
  senders: [
    {
      id: 'sid_1',
      from_email: 'hello@shop.ba',
      domain: 'shop.ba',
      verification_status: 'verified',
      dmarc_policy: 'quarantine',
    },
  ],
});

const CAP = {
  id: 'fcp_1',
  name: 'Email: max 4 / 7 days',
  channel: 'email',
  applies_to: 'all_marketing',
  max_messages: 4,
  window_seconds: 604_800,
  on_exceed: 'drop',
  exempt_journey_ids: [],
  is_active: true,
  version: 1,
  created_at: STAMP,
  updated_at: STAMP,
};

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
  quiet_hours: { email: { enabled: true, start: '21:00', end: '08:00' } },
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
describe('Sent messages (F19 §12.18, F19.35)', () => {
  it('says in plain words why a message was not sent, without internal codes', async () => {
    renderDashboard(`${BASE}/messages`, {
      permissions: ['messages:read'],
      handle: (url) => (url.includes('/message') ? json(MESSAGES) : undefined),
    });
    const table = await screen.findByRole('table', { name: 'Messages' });
    expect(within(table).getByText('Winter sale')).toBeVisible();
    expect(within(table).getByText('Not sent')).toBeVisible();
    expect(
      within(table).getByText("This customer hasn't agreed to marketing emails."),
    ).toBeVisible();
    expect(screen.queryByText('brd_1')).not.toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: 'Customer code' })).not.toBeInTheDocument();
  });
});

describe('Email delivery (F19 §12.16, F19.35)', () => {
  it('shows the numbers and leaves technical parts out', async () => {
    renderDashboard(`${BASE}/deliverability`, {
      permissions: ['messages:read'],
      handle: (url) => {
        if (url.includes('deliverability')) return json(REPORT);
        if (url.includes('messaging')) return json(OVERVIEW);
        return undefined;
      },
    });
    expect(await screen.findByRole('heading', { name: 'Email delivery' })).toBeVisible();
    expect(screen.getByText('Address does not exist')).toBeVisible();
    expect(screen.getByText('hello@shop.ba')).toBeVisible();
    expect(screen.queryByText('quarantine')).not.toBeInTheDocument();
    expect(screen.queryByText('5.1.1')).not.toBeInTheDocument();
  });
});

describe('Message limits and quiet hours (F19 §12.14, F19.35)', () => {
  it('lists the limits and changes one', async () => {
    const user = userEvent.setup();
    const sent: unknown[] = [];
    renderDashboard(`${BASE}/settings/messaging?tab=limits`, {
      permissions: ['messages:read', 'messages:configure'],
      handle: (url, init) => {
        const write = init?.method !== undefined && init.method !== 'GET';
        if (write) sent.push(JSON.parse(init.body as string));
        if (url.includes('frequency-cap'))
          return json(write ? CAP : { items: [CAP], page_info: MESSAGES.page_info });
        if (url.includes('automation-settings')) return json(SETTINGS);
        if (url.includes('channel-config'))
          return json({ items: [], page_info: MESSAGES.page_info });
        return undefined;
      },
    });
    const table = await screen.findByRole('table', { name: 'Limits' });
    expect(within(table).getByText('7 days')).toBeInTheDocument();
    await user.click(within(table).getByRole('button', { name: 'Edit limit' }));
    const dialog = await screen.findByRole('dialog');
    const maximum = within(dialog).getByRole('spinbutton', { name: 'Emails at most' });
    await user.clear(maximum);
    await user.type(maximum, '2');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(sent).toContainEqual(
        expect.objectContaining({ max_messages: 2, window_seconds: 604_800, is_active: true }),
      );
    });
  });

  it('changes the quiet hours', async () => {
    const user = userEvent.setup();
    const sent: unknown[] = [];
    renderDashboard(`${BASE}/settings/messaging?tab=quiet`, {
      permissions: ['messages:read', 'messages:configure'],
      handle: (url, init) => {
        const write = init?.method !== undefined && init.method !== 'GET';
        if (write) sent.push(JSON.parse(init.body as string));
        if (url.includes('frequency-cap'))
          return json(write ? CAP : { items: [CAP], page_info: MESSAGES.page_info });
        if (url.includes('automation-settings')) return json(SETTINGS);
        if (url.includes('channel-config'))
          return json({ items: [], page_info: MESSAGES.page_info });
        return undefined;
      },
    });
    await user.click(await screen.findByRole('switch', { name: 'Hold marketing emails at night' }));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(sent).toContainEqual({
        quiet_hours: { email: { enabled: false, start: '21:00', end: '08:00' } },
      });
    });
  });
});
