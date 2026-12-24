import { notificationSettingList } from '@commerce/contracts';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { renderDashboard } from './dashboard-fixture';

const channel = (name: string, enabled: boolean, extra: Record<string, unknown> = {}) => ({
  channel: name,
  sales_channel_id: null,
  is_enabled: enabled,
  is_default: true,
  template_id: name === 'email' ? 'tpl_1' : null,
  template_key: name === 'email' ? 'ntf-x-email' : null,
  sender_identity_id: null,
  delay_seconds: 0,
  conditions: {},
  staff_recipients: null,
  bcc_emails: [],
  attach_invoice_pdf: false,
  superseded_by_journey_id: null,
  deliverable: name === 'email',
  version: 0,
  ...extra,
});
const setting = (key: string, group: string, channels: ReturnType<typeof channel>[]) => ({
  notification_key: key,
  group,
  audience: group === 'staff' ? 'staff' : 'customer',
  message_class: 'transactional',
  triggers: [],
  staff_alert_type: null,
  invoice_attachable: group === 'orders',
  channels,
  overridden_sales_channel_ids: [],
});

function settings(providerMissing = false) {
  return notificationSettingList.output.parse({
    items: [
      setting('order.confirmation', 'orders', [channel('email', true)]),
      setting('order.fulfillment_shipped', 'shipping', [
        channel('email', true),
        channel('sms', false),
      ]),
      setting('staff.new_order', 'staff', [channel('in_app', true), channel('email', false)]),
    ],
    email_provider_missing: providerMissing,
  });
}

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
const PATH = '/demo/webshop/production/settings/notifications';

function render(permissions: string[], providerMissing = false) {
  const sent: { method: string; body: Record<string, unknown> }[] = [];
  const data = settings(providerMissing);
  const view = renderDashboard(PATH, {
    permissions,
    handle: (url, init) => {
      if (!url.startsWith('/env/api/notification-setting')) return undefined;
      if (init?.method && init.method !== 'GET') {
        sent.push({
          method: init.method,
          body: (typeof init.body === 'string' ? JSON.parse(init.body) : {}) as Record<
            string,
            unknown
          >,
        });
        return json(200, data.items[0]);
      }
      return json(200, data);
    },
  });
  return { ...view, sent };
}

describe('notification settings (F19 §12.15)', () => {
  it('lists notifications by group with channel switches, read-only for readers', async () => {
    render(['messages:read'], true);
    const orders = await screen.findByRole('rowgroup', { name: 'Orders' });
    expect(within(orders).getByText('Order confirmation')).toBeInTheDocument();
    expect(within(orders).getByText('Enabled')).toBeInTheDocument();
    expect(
      within(orders).getByRole('switch', { name: 'Order confirmation: Email' }),
    ).toBeDisabled();
    expect(screen.getByRole('rowgroup', { name: 'Staff' })).toBeInTheDocument();
    expect(
      screen.getByText(
        'Order confirmation emails are not being sent. Add an email delivery extension.',
      ),
    ).toBeInTheDocument();
  });

  it('switches a channel on', async () => {
    const user = userEvent.setup();
    const { sent } = render(['messages:read', 'messages:configure']);
    await user.click(await screen.findByRole('switch', { name: 'Shipped: SMS' }));
    expect(sent.at(-1)).toMatchObject({
      method: 'PATCH',
      body: { notification_key: 'order.fulfillment_shipped', channel: 'sms', is_enabled: true },
    });
  });

  it('BR-F19-103: turning off the order confirmation asks first', async () => {
    const user = userEvent.setup();
    const { sent } = render(['messages:read', 'messages:configure']);
    await user.click(await screen.findByRole('switch', { name: 'Order confirmation: Email' }));
    expect(sent).toHaveLength(0);
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Turn off' }));
    expect(sent.at(-1)?.body).toMatchObject({
      notification_key: 'order.confirmation',
      is_enabled: false,
      confirm_disable: true,
    });
  });

  it('configures delay and BCC in the drawer', async () => {
    const user = userEvent.setup();
    const { sent } = render(['messages:read', 'messages:configure']);
    await user.click(await screen.findByRole('button', { name: 'Configure: Shipped' }));
    const sheet = await screen.findByRole('dialog');
    const delay = within(sheet).getByLabelText(/^Delay \(minutes\)/);
    await user.clear(delay);
    await user.type(delay, '15');
    await user.type(within(sheet).getByLabelText(/^BCC addresses/), 'archive@shop.ba');
    await user.click(within(sheet).getByRole('button', { name: 'Save' }));
    expect(sent.at(-1)?.body).toMatchObject({
      notification_key: 'order.fulfillment_shipped',
      channel: 'email',
      delay_seconds: 900,
      bcc_emails: ['archive@shop.ba'],
    });
  });
});
