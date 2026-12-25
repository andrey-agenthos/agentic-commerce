import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { renderDashboard } from './dashboard-fixture';
import { listItem, page } from './products-fixture';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
const BASE = '/demo/webshop/production';
const summary = (id: string, name: string) => ({ id, name, slug: id, status: 'active' });

function relation(id: string, target: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    source_product: summary('prd_suit', 'Navy suit'),
    source_variant_id: null,
    target_product: summary(`prd_${target}`, target),
    target_variant_id: null,
    relation_type: 'complementary',
    origin: 'manual',
    origin_detail: 'manual',
    origin_scores: {},
    status: 'active',
    score: '1',
    confidence: null,
    sort_order: 0,
    is_pinned: false,
    reason_code: null,
    reason_params: {},
    rule_id: null,
    inverse_relation_id: null,
    channel_ids: [],
    valid_from: null,
    valid_until: null,
    suggested_quantity: null,
    reviewed_by: null,
    reviewed_at: null,
    review_note: null,
    rejection_reason_code: null,
    conflict: false,
    conflicts: [],
    performance_factor: '1',
    version: 1,
    created_at: '2026-12-01T10:00:00.000Z',
    updated_at: '2026-12-01T10:00:00.000Z',
    ...extra,
  };
}

const EMPTY_TYPES = {
  complementary: [],
  accessory: [],
  add_on: [],
  spare_part: [],
  cross_sell: [],
  upsell: [],
  alternative: [],
  replacement: [],
  frequently_bought_together: [],
};

function render(permissions: string[], calls: { url: string; body: unknown }[]) {
  return renderDashboard(`${BASE}/merchandising/relations`, {
    permissions,
    handle: (url, init) => {
      const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : null;
      if (url.startsWith('/env/api/product?') || url.startsWith('/env/api/product/list')) {
        return json(200, page([listItem(1, { id: 'prd_suit', name: 'Navy suit' })]));
      }
      if (url.startsWith('/env/api/product/prd_suit/relations')) {
        return json(200, {
          by_type: {
            ...EMPTY_TYPES,
            complementary: [
              relation('rel_1', 'Silk tie'),
              relation('rel_2', 'Belt'),
              relation('rel_3', 'Pocket square', {
                status: 'suggested',
                origin: 'ai',
                origin_detail: 'llm',
              }),
            ],
          },
          counts: Object.fromEntries(
            Object.keys(EMPTY_TYPES).map((key) => [key, key === 'complementary' ? 2 : 0]),
          ),
        });
      }
      if (url.startsWith('/env/api/relation')) {
        calls.push({ url, body });
        if (url.includes('reorder')) return json(200, { items: [] });
        return json(200, { results: [] });
      }
      return undefined;
    },
  });
}

describe('related products (F11 §12.1)', () => {
  it('shows the relations of a product by type and reorders them', async () => {
    const calls: { url: string; body: unknown }[] = [];
    render(
      ['merchandising:read', 'merchandising:write', 'merchandising:delete', 'products:read'],
      calls,
    );
    await userEvent.type(await screen.findByRole('combobox', { name: 'Product' }), 'suit');
    await userEvent.click(await screen.findByRole('option', { name: /Navy suit/ }));
    const section = await screen.findByRole('region', { name: 'Complementary' });
    expect(within(section).getByText('Silk tie')).toBeTruthy();
    expect(within(section).getByText('Suggested')).toBeTruthy();
    await userEvent.click(within(section).getByRole('button', { name: 'Move Silk tie down' }));
    await waitFor(() => {
      expect(calls.find((call) => call.url.includes('reorder'))?.body).toEqual({
        source_product_id: 'prd_suit',
        relation_type: 'complementary',
        ordered_ids: ['rel_2', 'rel_1'],
      });
    });
    await userEvent.click(within(section).getByRole('button', { name: 'Approve' }));
    await waitFor(() => {
      expect(calls.find((call) => call.url.includes('approve'))?.body).toEqual({ ids: ['rel_3'] });
    });
  });

  it('is read-only without merchandising:write', async () => {
    render(['merchandising:read', 'products:read'], []);
    await userEvent.type(await screen.findByRole('combobox', { name: 'Product' }), 'suit');
    await userEvent.click(await screen.findByRole('option', { name: /Navy suit/ }));
    const section = await screen.findByRole('region', { name: 'Complementary' });
    expect(within(section).queryByRole('button', { name: 'Approve' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Add' })).toBeNull();
  });
});
