import { staffAlertTypeList, staffNotificationPreferenceList } from '@commerce/contracts';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { renderDashboard } from './dashboard-fixture';

const TYPES = staffAlertTypeList.output.parse({
  items: [
    ['order.new', 'orders', 'orders:read', true, { min_total: 'money' }],
    ['stock.low', 'inventory', 'inventory:read', false, {}],
    ['export.ready', 'jobs', null, true, {}],
  ].map(([key, group, permission, has, config]) => ({
    key,
    group,
    required_permission: permission,
    owner_only: permission === null,
    defaults: { in_app: true, email: false },
    config,
    severity: 'info',
    user_has_permission: has,
  })),
});
const prefs = (email: boolean) =>
  staffNotificationPreferenceList.output.parse({
    user_id: 'usr_1',
    items: ['order.new', 'stock.low', 'export.ready'].map((alert_type) => ({
      alert_type,
      in_app: true,
      email,
      slack: false,
      slack_target: null,
      delivery: 'immediate',
      channel_ids: null,
      config: {},
      muted_until: null,
      is_default: true,
      updated_at: null,
    })),
  });

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

function render() {
  const sent: { url: string; body: Record<string, unknown> }[] = [];
  const view = renderDashboard('/demo/webshop/production/account/notifications', {
    permissions: ['dashboard:read'],
    handle: (url, init) => {
      if (url.startsWith('/env/api/staff-alert-type')) return json(200, TYPES);
      if (!url.startsWith('/env/api/staff-notification-preference')) return undefined;
      if (init?.method && init.method !== 'GET') {
        sent.push({
          url,
          body: init.body ? (JSON.parse(init.body as string) as Record<string, unknown>) : {},
        });
        if (url.endsWith('/test')) return json(200, { sent: false });
        return json(200, prefs(sent.length > 0));
      }
      return json(200, prefs(false));
    },
  });
  return { ...view, sent };
}

describe('staff alert preferences screen (F05 §12.15)', () => {
  it('lists the alerts the user can receive, grouped, and hides the others', async () => {
    render();
    expect(await screen.findByText('New order')).toBeInTheDocument();
    expect(screen.getByText('Export ready')).toBeInTheDocument();
    expect(screen.queryByText('Low stock')).toBeNull();
    expect(screen.getByRole('heading', { name: 'Orders' })).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: 'New order: Slack' })).toBeDisabled();
  });

  it('saves a toggle, a threshold and a reset, and reports a test that was not delivered', async () => {
    const user = userEvent.setup();
    const { sent } = render();
    await user.click(await screen.findByRole('checkbox', { name: 'New order: Email' }));
    expect(sent[0]).toMatchObject({
      url: expect.stringContaining('/staff-notification-preference') as string,
      body: { items: [{ alert_type: 'order.new', email: true }] },
    });
    const total = screen.getByLabelText('Minimum order total');
    await user.type(total, '50');
    await user.tab();
    expect(sent.at(-1)?.body).toEqual({
      items: [{ alert_type: 'order.new', config: { min_total: '50' } }],
    });
    await user.click(screen.getAllByRole('button', { name: 'Send test' })[0] as HTMLElement);
    expect(await screen.findByText('The test could not be delivered yet')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Reset to defaults' }));
    expect(await screen.findByText('Preferences reset')).toBeInTheDocument();
  });
});
