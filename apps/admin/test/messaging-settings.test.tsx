import { messagingChannelConfigList, senderIdentityList } from '@commerce/contracts';
import { screen, within } from '@testing-library/react';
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
    expect(within(sms).getByText('No provider for this channel.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add provider' })).toBeNull();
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
    expect(within(sheet).getAllByText('Degraded').length).toBeGreaterThan(0);
    await user.click(within(sheet).getByRole('button', { name: 'Check now' }));
    await screen.findByRole('dialog');
    expect(sent.at(-1)).toMatchObject({ method: 'POST' });
    expect(sent.at(-1)?.url).toContain('/sender-identity/sid_1/verify');
  });
});
