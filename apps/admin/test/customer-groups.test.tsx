import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { renderDashboard } from './dashboard-fixture';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

const PAGE = {
  page_info: {
    has_next_page: false,
    has_previous_page: false,
    start_cursor: null,
    end_cursor: null,
  },
};

const GROUP = {
  id: 'cgr_1',
  name: 'Wholesale',
  slug: 'wholesale',
  description: null,
  kind: 'static',
  rules: null,
  status: 'active',
  color: null,
  auto_assign_on_signup: false,
  is_storefront_visible: false,
  member_count: 12,
  recompute_status: 'idle',
  last_recomputed_at: null,
  last_recompute_error: null,
  rules_version: 1,
  metadata: {},
  version: 1,
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-01T00:00:00.000Z',
};

const BASE = '/demo/webshop/production';

type Call = { url: string; method: string; body: unknown };

function render(
  permissions: string[],
  calls: Call[] = [],
  overrides: (call: Call) => Response | undefined = () => undefined,
) {
  return renderDashboard(`${BASE}/customer-groups`, {
    permissions,
    handle: (url, init) => {
      const call = {
        url,
        method: init?.method ?? 'GET',
        body: typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined,
      };
      calls.push(call);
      const special = overrides(call);
      if (special) return special;
      if (url.startsWith('/env/api/customer-group/preview-rules')) {
        return json(200, { matching_count: 7, sample: [] });
      }
      if (url.startsWith('/env/api/customer-group') && call.method === 'GET') {
        return json(200, { items: [GROUP], ...PAGE });
      }
      if (url.startsWith('/env/api/customer-group')) return json(200, GROUP);
      return undefined;
    },
  });
}

describe('customer groups (F14.7 §12.4)', () => {
  it('lists groups with kind and members', async () => {
    render(['customers:read']);
    expect(await screen.findByText('Wholesale')).toBeTruthy();
    expect(screen.getByText('Static')).toBeTruthy();
    expect(screen.getByText('12')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Create group' })).toBeNull();
  });

  it('creates a rule-based group and previews its rules', async () => {
    const calls: Call[] = [];
    render(['customers:read', 'customers:write'], calls);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Create group' }));
    await user.type(screen.getByLabelText('Name'), 'Loyal');
    await user.click(screen.getByLabelText('Rule-based'));
    await user.click(screen.getByRole('button', { name: 'Add condition' }));
    await user.type(screen.getByLabelText('Value'), '5');
    await user.click(screen.getByRole('button', { name: 'Preview' }));
    expect(await screen.findByText('≈ 7 customers match')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Save' }));
    const created = calls.find(
      (call) => call.method === 'POST' && call.url.split('?')[0] === '/env/api/customer-group',
    );
    expect(created?.body).toMatchObject({
      name: 'Loyal',
      kind: 'rule_based',
      rules: { match: 'all', conditions: [{ field: 'orders_count', op: 'gte', value: 5 }] },
    });
  });

  it('asks again before force-deleting a group that price lists use', async () => {
    const calls: Call[] = [];
    render(['customers:read', 'customers:write', 'customers:delete'], calls, (call) =>
      call.method === 'DELETE' && (call.body as { force?: boolean } | undefined)?.force !== true
        ? json(409, { errors: [{ code: 'DEPENDENCY', message: 'Used.' }] })
        : undefined,
    );
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Delete' }));
    await user.click(await screen.findByRole('button', { name: 'Delete group' }));
    expect(await screen.findByText('Wholesale is used by price lists')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Delete and remove from price lists' }));
    const deletes = calls.filter((call) => call.method === 'DELETE');
    expect(deletes.map((call) => (call.body as { force: boolean }).force)).toEqual([false, true]);
  });
});
