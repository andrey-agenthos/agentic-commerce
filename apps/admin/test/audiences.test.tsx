import { segmentGet, segmentList, segmentPreview } from '@commerce/contracts';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { renderDashboard } from './dashboard-fixture';

const PATH = '/demo/webshop/production/campaigns?tab=audiences';
const STAMP = '2026-12-01T10:00:00.000Z';
const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });

const CUSTOM = {
  type: 'order_aggregate',
  metric: 'aov',
  operator: 'lt',
  value: { amount: '20', currency: 'BAM' },
} as const;

const SEGMENT = segmentGet.output.parse({
  id: 'seg_1',
  name: 'Small baskets',
  description: null,
  kind: 'dynamic',
  definition: { version: 1, root: { type: 'group', op: 'and', conditions: [CUSTOM] } },
  member_count: 12,
  member_count_reachable_email: 7,
  counted_at: STAMP,
  version: 3,
  created_at: STAMP,
  updated_at: STAMP,
});
const LIST = segmentList.output.parse({
  items: [SEGMENT],
  page_info: {
    has_next_page: false,
    has_previous_page: false,
    start_cursor: null,
    end_cursor: null,
  },
});
const PREVIEW = segmentPreview.output.parse({
  count: 1,
  reachable: { email: 1 },
  sample: [{ customer_id: 'cus_1', name: 'Amra', email_masked: 'a***@shop.ba' }],
});

function render(path = PATH) {
  const sent: { method: string; url: string; body: unknown }[] = [];
  renderDashboard(path, {
    permissions: ['segments:read', 'segments:write', 'segments:delete'],
    handle: (url, init) => {
      if (url.includes('user-preference')) {
        return json({
          values: { 'campaigns.technical_details': false },
          defaults: ['campaigns.technical_details'],
        });
      }
      if (!url.includes('/segment')) return undefined;
      const method = init?.method ?? 'GET';
      if (method !== 'GET') {
        sent.push({ method, url, body: JSON.parse((init?.body as string | undefined) ?? '{}') });
      }
      if (url.includes('preview')) return json(PREVIEW);
      if (method !== 'GET' || url.includes('seg_1')) return json(SEGMENT);
      return json(LIST);
    },
  });
  return { sent };
}

describe('audiences (F19 §12.5, §12.6, F19.5 part 1)', () => {
  it('lists audiences with who they pick', async () => {
    render();
    const row = await screen.findByRole('listitem', { name: 'Small baskets' });
    expect(row).toHaveTextContent('12 customers');
    expect(row).toHaveTextContent('7 can receive email');
  });

  it('builds a sentence and saves the rule it stands for', async () => {
    const user = userEvent.setup();
    const { sent } = render(`${PATH}&audience=new`);
    await user.type(await screen.findByRole('textbox', { name: 'Name' }), 'Lapsed');
    await user.click(screen.getByRole('button', { name: 'Add a sentence' }));
    await user.click(
      await screen.findByRole('menuitem', {
        name: 'Has ordered before, but not in the last … days',
      }),
    );
    const days = screen.getByRole('spinbutton', { name: 'Number of days' });
    expect(days).toHaveValue(90);
    expect(await screen.findByText('1 customer', {}, { timeout: 3000 })).toBeVisible();
    expect(screen.getByText('Amra')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Save audience' }));
    await waitFor(() => {
      expect(sent.some((call) => call.method === 'POST' && !call.url.includes('preview'))).toBe(
        true,
      );
    });
    const saved = sent.find((call) => !call.url.includes('preview'))?.body;
    expect(saved).toMatchObject({
      name: 'Lapsed',
      definition: {
        root: {
          op: 'and',
          conditions: [
            {
              type: 'group',
              conditions: [
                { metric: 'orders_count', operator: 'gte', value: 1 },
                { metric: 'days_since_last_order', operator: 'gte', value: 90 },
              ],
            },
          ],
        },
      },
    });
  });

  it('AC-F19-90 shows a rule that is no sentence and saves other changes without touching it', async () => {
    const user = userEvent.setup();
    const { sent } = render(`${PATH}&audience=seg_1`);
    const line = await screen.findByRole('listitem', { name: 'Sentence 1' });
    expect(
      within(line).getByText('A custom rule made outside this screen. It is kept as it is.'),
    ).toBeVisible();
    expect(line.querySelector('code')).toBeNull();
    const name = screen.getByRole('textbox', { name: 'Name' });
    await user.clear(name);
    await user.type(name, 'Renamed');
    await user.click(screen.getByRole('button', { name: 'Save audience' }));
    await waitFor(() => {
      expect(sent.some((call) => call.method === 'PATCH')).toBe(true);
    });
    expect(sent.find((call) => call.method === 'PATCH')?.body).toMatchObject({
      name: 'Renamed',
      expected_version: 3,
      definition: { root: { conditions: [CUSTOM] } },
    });
  });

  it('does not count or save a sentence with an empty field', async () => {
    const user = userEvent.setup();
    render(`${PATH}&audience=new`);
    await user.type(await screen.findByRole('textbox', { name: 'Name' }), 'Tagged');
    await user.click(screen.getByRole('button', { name: 'Add a sentence' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Has the tag …' }));
    expect(screen.getByText('Fill in the empty field to count this sentence.')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Save audience' })).toBeDisabled();
    await user.type(screen.getByRole('textbox', { name: 'Tag' }), 'vip');
    expect(screen.getByRole('button', { name: 'Save audience' })).toBeEnabled();
  });
});
