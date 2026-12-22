import {
  broadcastCreate,
  broadcastGet,
  broadcastList,
  broadcastPreviewAudience,
  broadcastStats,
  journeyResults,
  segmentList,
  templateList,
} from '@commerce/contracts';
import { bannedWordsIn } from '@commerce/messages';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { renderDashboard } from './dashboard-fixture';

const BASE = '/demo/webshop/production/campaigns';
const STAMP = '2026-12-01T10:00:00.000Z';
const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
const PAGE = {
  has_next_page: false,
  has_previous_page: false,
  start_cursor: null,
  end_cursor: null,
};

const DRAFT = broadcastGet.output.parse({
  id: 'bct_1',
  name: 'Winter sale',
  status: 'draft',
  audience: { include_segment_ids: ['seg_1'] },
  template_id: null,
  template_version_id: null,
  sender_identity_id: null,
  topic_id: null,
  send_mode: null,
  send_at: null,
  recipient_count: null,
  started_at: null,
  completed_at: null,
  cancelled_at: null,
  created_at: STAMP,
  updated_at: STAMP,
  version: 1,
});
const SENT = { ...DRAFT, id: 'bct_2', name: 'Autumn sale', status: 'sent', recipient_count: 1000 };
const RULE = { click_window_hours: 120, open_window_hours: 0 };
const COUNTS = {
  recipients: 1000,
  waiting: 0,
  sent: 850,
  delivered: 840,
  opened: 400,
  clicked: 90,
  unsubscribed: 2,
  failed: 0,
  skipped: 150,
  skipped_by_reason: [{ reason: 'frequency_cap', count: 150 }],
  orders: 3,
  revenue: [{ currency: 'BAM', gross: '240.00', net: '210.00' }],
} as const;
const STATS = broadcastStats.output.parse({
  broadcast_id: 'bct_2',
  attribution: RULE,
  ...COUNTS,
});
const LIST = broadcastList.output.parse({
  items: [{ ...SENT, summary: { sent: 850, clicked: 90, orders: 3, revenue: COUNTS.revenue } }],
  page_info: PAGE,
});
const SEGMENTS = segmentList.output.parse({
  items: [
    {
      id: 'seg_1',
      name: 'Regulars',
      description: null,
      kind: 'dynamic',
      definition: {
        version: 1,
        root: {
          type: 'group',
          op: 'and',
          conditions: [
            {
              type: 'order_aggregate',
              metric: 'aov',
              operator: 'lt',
              value: { amount: '20', currency: 'BAM' },
            },
          ],
        },
      },
      member_count: 1000,
      member_count_reachable_email: 900,
      counted_at: STAMP,
      version: 1,
      created_at: STAMP,
      updated_at: STAMP,
    },
  ],
  page_info: PAGE,
});
const PREVIEW = broadcastPreviewAudience.output.parse({
  count: 1000,
  will_receive: 850,
  skipped: 150,
  skipped_by_reason: COUNTS.skipped_by_reason,
});

function render(path: string, permissions = ['messages:read', 'messages:send_broadcast']) {
  const sent: { method: string; url: string; body: unknown }[] = [];
  renderDashboard(path, {
    permissions: [...permissions, 'segments:read', 'templates:read', 'automations:read'],
    handle: (url, init) => {
      if (url.includes('user-preference')) {
        return json({
          values: { 'campaigns.technical_details': false },
          defaults: ['campaigns.technical_details'],
        });
      }
      const method = init?.method ?? 'GET';
      if (method !== 'GET') {
        sent.push({ method, url, body: JSON.parse((init?.body as string | undefined) ?? '{}') });
      }
      if (url.includes('/segment')) return json(SEGMENTS);
      if (url.includes('/template')) {
        return json(templateList.output.parse({ items: [], page_info: PAGE }));
      }
      if (url.includes('/journey/jrn_1/results')) {
        return json(
          journeyResults.output.parse({
            journey_id: 'jrn_1',
            attribution: RULE,
            total: COUNTS,
            steps: [{ node_id: 'n_1', email_name: 'Come back', ...COUNTS }],
          }),
        );
      }
      if (url.includes('preview-audience')) return json(PREVIEW);
      if (url.includes('/stats')) return json(STATS);
      if (url.includes('/broadcast/bct_2')) return json(broadcastGet.output.parse(SENT));
      if (url.includes('/broadcast/bct_1')) return json(DRAFT);
      if (url.includes('/broadcast') && method === 'POST') {
        return new Response(JSON.stringify(broadcastCreate.output.parse(DRAFT)), { status: 201 });
      }
      if (url.includes('/broadcast')) return json(LIST);
      return undefined;
    },
  });
  return { sent };
}

/** F19 §12.0.1: the words a merchant must not meet. */
function expectPlainWords() {
  expect(bannedWordsIn('campaigns.screen', document.body.textContent)).toEqual([]);
}

const RULE_TEXT = 'An order counts when the customer clicked an email up to 5 days earlier.';

describe('one-time emails (F19 §12.9, F19.19 part 1)', () => {
  it('lists them with what they achieved', async () => {
    render(`${BASE}?tab=one_time`);
    const row = await screen.findByRole('listitem', { name: 'Autumn sale' });
    expect(row).toHaveTextContent('Sent');
    expect(row).toHaveTextContent('850 sent · 90 clicked · 3 orders');
    expectPlainWords();
  });

  it('saves the audience as a draft before asking for the email', async () => {
    const user = userEvent.setup();
    const { sent } = render(`${BASE}?tab=one_time&email=new`);
    const next = await screen.findByRole('button', { name: 'Next' });
    expect(next).toBeDisabled();
    await user.type(screen.getByRole('textbox', { name: 'Name' }), 'Winter sale');
    await user.click(await screen.findByRole('checkbox', { name: /Regulars/ }));
    await user.click(next);
    expect(await screen.findByText('Which email?')).toBeInTheDocument();
    expect(sent.find((call) => call.url.endsWith('/broadcast'))?.body).toMatchObject({
      name: 'Winter sale',
      audience: { include_segment_ids: ['seg_1'] },
    });
    expectPlainWords();
  });

  it('says how many will be skipped, and why (AC-F19-92)', async () => {
    const user = userEvent.setup();
    const ready = { ...DRAFT, template_id: 'tpl_1', send_mode: 'immediate' };
    renderDashboard(`${BASE}?tab=one_time&email=bct_1`, {
      permissions: ['messages:read', 'messages:send_broadcast', 'segments:read', 'templates:read'],
      handle: (url) => {
        if (url.includes('user-preference')) {
          return json({ values: { 'campaigns.technical_details': false }, defaults: [] });
        }
        if (url.includes('/segment')) return json(SEGMENTS);
        if (url.includes('/template')) return json({ items: [], page_info: PAGE });
        if (url.includes('preview-audience')) return json(PREVIEW);
        if (url.includes('/broadcast')) return json(ready);
        return undefined;
      },
    });
    for (let step = 0; step < 3; step += 1) {
      const next = await screen.findByRole('button', { name: 'Next' });
      await waitFor(() => {
        expect(next).toBeEnabled();
      });
      await user.click(next);
      await waitFor(() => {
        const current = screen.getAllByRole('listitem').find((item) => item.ariaCurrent);
        expect(current).toHaveTextContent(String(step + 2));
      });
    }
    expect(await screen.findByText('850 customers will receive it.')).toBeInTheDocument();
    expect(screen.getByText('150 customers will be skipped.')).toBeInTheDocument();
    expect(
      screen.getByText('This customer already got as many marketing emails as your limit allows.'),
    ).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Send now' }));
    const dialog = await screen.findByRole('dialog', { name: 'Send Winter sale now?' });
    expect(within(dialog).getByText(/It goes to 850 customers/)).toBeInTheDocument();
    expectPlainWords();
  });
});

describe('results (F19 §12.10, F19.20 part 1)', () => {
  it('states the rule and the reasons for a sent email', async () => {
    render(`${BASE}?tab=one_time&email=bct_2`, ['messages:read']);
    expect(await screen.findByText(RULE_TEXT)).toBeInTheDocument();
    expect(screen.getByText('Revenue').parentElement).toHaveTextContent('210');
    expect(
      screen.getByText('This customer already got as many marketing emails as your limit allows.'),
    ).toBeInTheDocument();
    expectPlainWords();
  });

  it('shows an automation in total and per step, without ids', async () => {
    render(`${BASE}/automations/jrn_1/results`);
    expect(await screen.findByText(RULE_TEXT)).toBeInTheDocument();
    const step = screen.getByRole('article', { name: 'Email 1' });
    expect(within(step).getByRole('heading', { name: /^Email 1.*Come back$/ })).toBeInTheDocument();
    expect(within(step).getByText('Orders').parentElement).toHaveTextContent('3');
    expect(screen.queryByText(/n_1/)).not.toBeInTheDocument();
    expectPlainWords();
  });
});
