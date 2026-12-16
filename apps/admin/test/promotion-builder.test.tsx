import { promotionCreate } from '@commerce/contracts';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import {
  ALL_PRODUCTS,
  TEMPLATES,
  appendAt,
  barsOf,
  builderCanShow,
  draftFromPromotion,
  draftFromTemplate,
  draftToPayload,
  emptyDraft,
  periodOf,
  readinessIssues,
  replaceAt,
  shiftPeriod,
  simplify,
  toggleGroupOp,
} from '../src/features/discounts';
import { renderDashboard } from './dashboard-fixture';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
const PAGE = {
  page_info: {
    has_next_page: false,
    has_previous_page: false,
    start_cursor: null,
    end_cursor: null,
  },
  total_count: 1,
  total_count_is_estimate: false,
};

const RULE = {
  id: 'prr_1',
  name: null,
  sort_order: 0,
  catalogue_predicate: { field: 'category', op: 'in_tree', value: ['cat_1'] },
  order_predicate: null,
  reward_type: 'item_discount',
  reward_value_type: 'percentage',
  reward_value: 20,
  tier_basis: null,
  tier_mode: null,
  bundle_reward_mode: null,
  repeat: false,
  unit_selection: 'most_expensive_first',
  reward_unit_selection: 'cheapest_first',
  gift_variant_ids: [],
  gift_quantity: 1,
  gift_selection: 'first_available',
  shipping_method_ids: [],
  shipping_country_codes: [],
  channels: [
    {
      channel_id: 'chn_pl_prod',
      currency: 'PLN',
      reward_value: null,
      max_discount_amount: null,
      tiers: null,
      bundle_price_amount: null,
    },
  ],
  groups: [],
};

const PROMOTION = {
  id: 'prm_1',
  name: 'Black Friday suits',
  description: null,
  storefront_label: null,
  near_miss_template: null,
  type: 'catalogue',
  template_key: 'percent_off_products',
  status: 'draft',
  live_status: 'inactive',
  end_reason: null,
  starts_at: '2026-12-10T00:00:00.000Z',
  ends_at: '2026-12-20T00:00:00.000Z',
  started_at: null,
  ended_at: null,
  archived_at: null,
  priority: 10,
  is_code_gated: false,
  is_exclusive: true,
  combines_with_catalogue: true,
  combines_with_line: true,
  combines_with_order: true,
  combines_with_voucher: true,
  combines_with_shipping: true,
  eligible_customer_group_ids: [],
  excluded_customer_group_ids: [],
  eligible_segment_ids: [],
  eligible_loyalty_tier_ids: [],
  first_order_only: false,
  requires_login: false,
  max_redemptions: null,
  max_redemptions_per_customer: null,
  max_applications_per_order: null,
  budget_amounts: {},
  budget_overflow: 'cap',
  discount_totals: {},
  exclude_discounted_items: false,
  exclude_price_list_items: false,
  exclude_predicate: null,
  near_miss_enabled: true,
  show_on_storefront: true,
  external_reference: null,
  redemption_count: 0,
  rules: [RULE],
  translations: [],
  channel_ids: ['chn_pl_prod'],
  metadata: {},
  private_metadata: {},
  version: 3,
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-01T00:00:00.000Z',
};

const BASE = '/demo/webshop/production';
const ALL = ['discounts:read', 'discounts:write', 'discounts:publish', 'discounts:delete'];

type Call = { url: string; method: string; body: unknown };

function render(path: string, permissions = ALL, promotion: Record<string, unknown> = PROMOTION) {
  const calls: Call[] = [];
  const view = renderDashboard(path, {
    permissions,
    handle: (url, init) => {
      const method = init?.method ?? 'GET';
      if (!url.startsWith('/env/api/')) return undefined;
      const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined;
      calls.push({ url, method, body });
      if (url.includes('validate-predicate'))
        return json(200, { valid: true, errors: [], warnings: [] });
      if (url.includes('matched-variants'))
        return json(200, { items: [], ...PAGE, total_count: 42 });
      if (url.startsWith('/env/api/promotion') && method === 'POST' && url.includes('/translate')) {
        return json(200, promotion);
      }
      if (url === '/env/api/promotion' && method === 'POST') {
        return json(200, { ...promotion, id: 'prm_new' });
      }
      if (/^\/env\/api\/promotion\/prm_[a-z0-9]+(\?|$)/.test(url)) return json(200, promotion);
      if (url.startsWith('/env/api/promotion')) return json(200, { items: [promotion], ...PAGE });
      return undefined;
    },
  });
  return { ...view, calls };
}

describe('promotion builder model (F13.16)', () => {
  it.each(TEMPLATES.map((template) => [template.id, template] as const))(
    'template %s produces a valid create payload',
    (_, template) => {
      const draft = { ...draftFromTemplate(template, ['chn_1']), name: 'Promo' };
      const payload = draftToPayload(draft);
      expect(() => promotionCreate.input.parse(payload)).not.toThrow();
      expect(payload.type).toBe(template.type);
      expect(payload.template_key).toBe(template.key);
      expect(payload.rules).toHaveLength(1);
      expect(payload.rules[0]?.channels.map((channel) => channel.channel_id)).toEqual(['chn_1']);
    },
  );

  it('round-trips a saved promotion through the draft', () => {
    const draft = draftFromPromotion(PROMOTION as never);
    const payload = draftToPayload(draft);
    expect(payload.rules[0]?.id).toBe('prr_1');
    expect(payload.rules[0]?.reward_value).toBe(20);
    expect(payload.rules[0]?.catalogue_predicate).toEqual(RULE.catalogue_predicate);
    expect(payload.is_exclusive).toBe(true);
  });

  it('lists what activation would refuse', () => {
    const draft = { ...emptyDraft('catalogue', ['chn_1']), name: 'Sale' };
    expect(readinessIssues(draft).map((issue) => issue.code)).toEqual(['value']);
    const ready = { ...draft, rules: draft.rules.map((rule) => ({ ...rule, reward_value: '20' })) };
    expect(readinessIssues(ready)).toEqual([]);
    const tiered = { ...emptyDraft('tiered', ['chn_1']), name: 'Tiers' };
    expect(readinessIssues(tiered)).toEqual([{ code: 'tiers', rule: 0, channel: 'chn_1' }]);
    const noChannels = { ...emptyDraft('shipping', []), name: 'Ship' };
    expect(readinessIssues(noChannels).map((issue) => issue.code)).toEqual(['channels']);
  });

  it('edits predicate trees immutably', () => {
    const leaf = { field: 'brand', op: 'in', value: ['brd_1'] };
    const tree = appendAt(null, [], leaf);
    expect(tree).toEqual({ and: [leaf] });
    const two = appendAt(tree, [], ALL_PRODUCTS);
    expect(toggleGroupOp(two, [])).toEqual({ or: [leaf, ALL_PRODUCTS] });
    expect(replaceAt(two, [0], null)).toEqual({ and: [ALL_PRODUCTS] });
    expect(simplify({ and: [{ or: [leaf] }] })).toEqual(leaf);
    expect(builderCanShow('catalogue', two)).toBe(true);
    expect(builderCanShow('catalogue', { field: 'attribute', op: 'eq', value: 1 })).toBe(false);
  });

  it('places calendar bars and flags exclusive overlaps', () => {
    const period = periodOf('month', '2026-12-16');
    expect(period.days).toHaveLength(31);
    expect(periodOf('week', '2026-12-16').days[0]).toBe('2026-12-14');
    expect(shiftPeriod('month', '2026-12-16', 1)).toBe('2027-01-01');
    const base = {
      status: 'active',
      started_at: null,
      ended_at: null,
      channel_ids: ['chn_1'],
    };
    const bars = barsOf(
      [
        {
          ...base,
          id: 'a',
          name: 'A',
          starts_at: '2026-12-10T10:00:00Z',
          ends_at: '2026-12-20T10:00:00Z',
          is_exclusive: true,
        },
        {
          ...base,
          id: 'b',
          name: 'B',
          starts_at: '2026-11-01T10:00:00Z',
          ends_at: null,
          is_exclusive: false,
        },
        {
          ...base,
          id: 'c',
          name: 'C',
          starts_at: '2027-02-01T10:00:00Z',
          ends_at: null,
          is_exclusive: false,
        },
      ],
      period,
      'UTC',
    );
    expect(bars.map((bar) => [bar.promotion.id, bar.from, bar.to, bar.conflict])).toEqual([
      ['a', 9, 19, true],
      ['b', 0, 30, true],
    ]);
  });
});

describe('promotion builder UI (F13.16)', () => {
  it('starts with the template picker and filters it', async () => {
    render(`${BASE}/promotions/new`);
    expect(await screen.findByRole('heading', { name: 'What kind of promotion?' })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Buy one, get one free/ })).toBeTruthy();
    await userEvent.type(screen.getByRole('textbox', { name: 'Search templates' }), 'shipping');
    expect(screen.queryByRole('button', { name: /Buy one, get one free/ })).toBeNull();
    expect(screen.getByRole('button', { name: /Free shipping/ })).toBeTruthy();
  });

  it.each(TEMPLATES.map((template) => [template.id, template.type] as const))(
    'creates a promotion from the %s template',
    async (id, type) => {
      const { calls } = render(`${BASE}/promotions/new?template=${id}`);
      const name = await screen.findByRole('textbox', { name: 'Name' });
      await userEvent.type(name, `Promo ${id}`);
      await userEvent.click(screen.getByRole('button', { name: 'Create promotion' }));
      await waitFor(() => {
        expect(
          calls.some((call) => call.method === 'POST' && call.url === '/env/api/promotion'),
        ).toBe(true);
      });
      const body = calls.find((call) => call.method === 'POST' && call.url === '/env/api/promotion')
        ?.body as {
        name: string;
        type: string;
        rules: unknown[];
      };
      expect(body.name).toBe(`Promo ${id}`);
      expect(body.type).toBe(type);
      expect(() => promotionCreate.input.parse(body)).not.toThrow();
      expect(await screen.findByRole('heading', { name: 'Black Friday suits' })).toBeTruthy();
    },
  );

  it('builds conditions with the condition builder and shows readiness', async () => {
    const { calls } = render(`${BASE}/promotions/new?template=order_percent`);
    await screen.findByRole('textbox', { name: 'Name' });
    const summary = screen.getByRole('region', { name: 'Summary' });
    expect(within(summary).getByText(/Enter a name/)).toBeTruthy();
    await userEvent.type(screen.getByRole('textbox', { name: 'Name' }), 'Ten off');
    await userEvent.type(screen.getByRole('textbox', { name: 'Percentage off' }), '10');
    expect(await within(summary).findByText('Ready to activate')).toBeTruthy();

    const cart = screen.getByRole('group', { name: 'Cart conditions' });
    await userEvent.click(within(cart).getByRole('button', { name: 'Add condition' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Subtotal' }));
    await userEvent.type(within(cart).getByRole('textbox', { name: 'Value PLN' }), '300');
    await waitFor(() => {
      expect(calls.some((call) => call.url.includes('validate-predicate'))).toBe(true);
    });

    await userEvent.click(screen.getByRole('button', { name: 'Create promotion' }));
    await waitFor(() => {
      expect(
        calls.some((call) => call.method === 'POST' && call.url === '/env/api/promotion'),
      ).toBe(true);
    });
    const body = calls.find((call) => call.method === 'POST' && call.url === '/env/api/promotion')
      ?.body as {
      rules: { order_predicate: unknown; reward_value: number }[];
    };
    expect(body.rules[0]?.order_predicate).toEqual({
      field: 'subtotal',
      op: 'gt',
      value: { by_currency: { PLN: '300' } },
    });
    expect(body.rules[0]?.reward_value).toBe(10);
  });

  it('saves an edited promotion with its version and replaced rules', async () => {
    const { calls } = render(`${BASE}/promotions/prm_1`);
    const name = await screen.findByRole('textbox', { name: 'Name' });
    await userEvent.clear(name);
    await userEvent.type(name, 'Suits sale');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(calls.some((call) => call.method === 'PATCH')).toBe(true);
    });
    const body = calls.find((call) => call.method === 'PATCH')?.body as Record<string, unknown>;
    expect(body.name).toBe('Suits sale');
    expect(body.expected_version).toBe(3);
    expect(body.rules_mode).toBe('replace');
  });

  it('confirms activation with a summary', async () => {
    const { calls } = render(`${BASE}/promotions/prm_1`);
    await screen.findByRole('heading', { name: 'Black Friday suits' });
    await userEvent.click(screen.getByRole('button', { name: 'Activate' }));
    const dialog = await screen.findByRole('dialog', { name: 'Activate this promotion?' });
    expect(within(dialog).getByText('Never combines with other discounts')).toBeTruthy();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Activate' }));
    await waitFor(() => {
      expect(calls.some((call) => call.url.endsWith('/activate'))).toBe(true);
    });
  });

  it('is read-only without discounts:write', async () => {
    render(`${BASE}/promotions/prm_1`, ['discounts:read']);
    const name = await screen.findByRole('textbox', { name: 'Name' });
    expect((name as HTMLInputElement).disabled).toBe(true);
    expect(screen.queryByRole('button', { name: 'Activate' })).toBeNull();
  });

  it('counts matched variants of a materialized promotion', async () => {
    render(`${BASE}/promotions/prm_1`, ALL, { ...PROMOTION, status: 'active' });
    expect(await screen.findByText('Matches 42 variants')).toBeTruthy();
    expect(screen.getByText('Changes apply immediately to live prices and carts.')).toBeTruthy();
  });

  it('draws the promotion calendar', async () => {
    render(`${BASE}/promotions/calendar?view=month&date=2026-12-01`);
    expect(await screen.findByRole('table', { name: 'Promotion calendar' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Black Friday suits' })).toBeTruthy();
  });
});
