import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { renderDashboard } from './dashboard-fixture';
import { listItem, page, product } from './products-fixture';
import { PROMOTION } from './promotion-fixture';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
const BASE = '/demo/webshop/production';
const money = (amount: string) => ({ amount, currency: 'PLN' });
const evidence = { attach_rate: 0.25, lift: 2.5, co_orders: 12 };

const T = '2026-12-20T10:00:00.000Z';
const COLLECTION = {
  id: 'col_wedding',
  name: 'Wedding',
  slug: 'wedding',
  description: null,
  kind: 'manual',
  rule_match: null,
  evaluation_scope: null,
  rules: [],
  sort_strategy: 'manual',
  best_selling_window_days: 30,
  materialization: {
    status: 'idle',
    materialized_at: null,
    rules_version: 0,
    materialized_rules_version: 0,
    error: null,
  },
  product_count: 12,
  pins_count: 0,
  exclusions_count: 0,
  channel_listings: [],
  background_image: null,
  seo: {
    title: null,
    description: null,
    keywords: [],
    og_image_asset_id: null,
    canonical_url: null,
    noindex: false,
    structured_data_overrides: null,
  },
  external_reference: null,
  translations: [],
  metadata: {},
  private_metadata: {},
  version: 1,
  created_at: T,
  updated_at: T,
};

function render(
  permissions: string[],
  calls: { url: string; body: unknown }[],
  path = '/merchandising/relations',
) {
  return renderDashboard(`${BASE}${path}`, {
    permissions,
    handle: (url, init) => {
      const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : null;
      if (url.startsWith('/env/api/product?') || url.startsWith('/env/api/product/list')) {
        return json(200, page([listItem(1, { id: 'prd_suit', name: 'Navy suit' })]));
      }
      if (url.startsWith('/env/api/product/prd_suit/relations')) {
        return json(200, { by_type: {}, counts: {} });
      }
      if (url.startsWith('/env/api/product/prd_suit')) {
        return json(
          200,
          product({ id: 'prd_suit', name: 'Navy suit', primary_category: 'cat_suits' }),
        );
      }
      if (url.startsWith('/env/api/collection')) return json(200, page([COLLECTION]));
      if (url.startsWith('/env/api/promotion/prm_1')) calls.push({ url, body });
      if (url.startsWith('/env/api/merchandising/bundle-offer')) calls.push({ url, body });
      if (url.startsWith('/env/api/merchandising/bundle-offer/partners')) {
        return json(200, {
          anchor_product_count: 1,
          truncated: false,
          groups: [
            {
              category_id: 'cat_ties',
              relation_count: 2,
              product_count: 2,
              ...evidence,
              products: [
                {
                  product_id: 'prd_tie',
                  name: 'Silk tie',
                  relation_ids: ['rel_1'],
                  relation_types: ['complementary'],
                  score: 0.8,
                  ...evidence,
                },
                {
                  product_id: 'prd_tie2',
                  name: 'Knit tie',
                  relation_ids: ['rel_2'],
                  relation_types: ['complementary'],
                  score: 0.5,
                  ...evidence,
                },
              ],
            },
          ],
        });
      }
      if (url.startsWith('/env/api/merchandising/bundle-offer/preview')) {
        return json(200, {
          currency: 'PLN',
          combinations: [
            {
              items: [
                {
                  product_id: 'prd_suit',
                  name: 'Navy suit',
                  variant_id: 'var_1',
                  role: 'anchor',
                  unit_price: money('1299.00'),
                },
                {
                  product_id: 'prd_tie',
                  name: 'Silk tie',
                  variant_id: 'var_2',
                  role: 'partner',
                  unit_price: money('149.00'),
                },
              ],
              items_total: money('1448.00'),
              discount: money('72.40'),
              total: money('1375.60'),
              savings_percent: 5,
              margin_after_discount: null,
              warnings: [],
            },
          ],
        });
      }
      if (url.startsWith('/env/api/merchandising/bundle-offer')) {
        return json(200, { promotion: PROMOTION, relation_ids: [] });
      }
      return undefined;
    },
  });
}

async function openWizard() {
  await userEvent.type(await screen.findByRole('combobox', { name: 'Product' }), 'suit');
  await userEvent.click(await screen.findByRole('option', { name: /Navy suit/ }));
  await userEvent.click(await screen.findByRole('button', { name: 'Create bundle offer' }));
  return screen.findByRole('dialog', { name: 'Create bundle offer from relations' });
}

describe('bundle offer wizard (F11 §12.5)', () => {
  it('builds a bundle offer from the relations of a product', async () => {
    const calls: { url: string; body: unknown }[] = [];
    render(
      ['merchandising:read', 'merchandising:write', 'products:read', 'discounts:write'],
      calls,
    );
    const dialog = await openWizard();
    expect(await within(dialog).findByText('1 product matches')).toBeTruthy();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Next' }));

    const group = await within(dialog).findByRole('region', { name: 'Group 1' });
    expect(within(group).getByText('Silk tie')).toBeTruthy();
    const next = within(dialog).getByRole('button', { name: 'Next' });
    expect(next.hasAttribute('disabled')).toBe(true);
    await userEvent.click(within(group).getByRole('checkbox'));
    await userEvent.click(within(group).getByRole('checkbox', { name: 'Silk tie' }));
    await userEvent.click(next);

    expect(await within(dialog).findByText(/1[\s,.]?375[.,]60/)).toBeTruthy();
    await waitFor(() => {
      expect(calls.find((call) => call.url.includes('preview'))?.body).toMatchObject({
        anchor: { kind: 'product', product_id: 'prd_suit' },
        groups: [{ product_ids: ['prd_tie'], label: 'Silk tie' }],
        reward: { kind: 'percent_all', percent: 5 },
        channel_id: 'chn_pl_prod',
      });
    });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Next' }));
    await userEvent.type(
      within(dialog).getByRole('textbox', { name: /Storefront label/ }),
      'Save 5 %',
    );
    await userEvent.click(within(dialog).getByRole('button', { name: 'Next' }));
    const draft = within(dialog).getByRole('button', { name: 'Save as draft' });
    const perOrder = within(dialog).getByRole('textbox', { name: 'Most times in one order' });
    await userEvent.type(perOrder, '0');
    expect(within(dialog).getByRole('alert')).toHaveTextContent('Use a whole number');
    expect(draft).toBeDisabled();
    await userEvent.clear(perOrder);
    await userEvent.type(perOrder, '2');
    const [budget] = within(dialog).getAllByRole('textbox', { name: /^Budget for / });
    if (budget) await userEvent.type(budget, '500');
    const starts = within(dialog).getByRole('textbox', { name: /^Starts/ });
    const ends = within(dialog).getByRole('textbox', { name: /^Ends/ });
    await userEvent.type(starts, '2027-01-10T10:00');
    await userEvent.type(ends, '2027-01-09T10:00');
    await userEvent.tab();
    expect(within(dialog).getByRole('alert')).toHaveTextContent('The end must be after the start.');
    await userEvent.clear(ends);
    await userEvent.type(ends, '2027-01-20T10:00');
    await userEvent.tab();
    await userEvent.click(draft);
    await waitFor(() => {
      expect(
        calls.find((call) => call.url === '/env/api/merchandising/bundle-offer'),
      ).toMatchObject({
        body: {
          name: 'Navy suit',
          anchor: { kind: 'product', product_id: 'prd_suit' },
          groups: [{ product_ids: ['prd_tie'], label: 'Silk tie' }],
          reward: { kind: 'percent_all', percent: 5 },
          channel_ids: ['chn_pl_prod'],
          combines_with_catalogue: false,
          storefront_label: 'Save 5 %',
          placements: ['pdp_bundle_offer', 'cart_fbt'],
          max_applications_per_order: 2,
          budget_amounts: { chn_pl_prod: '500' },
          starts_at: expect.stringMatching(/^2027-01-10T/) as string,
          ends_at: expect.stringMatching(/^2027-01-20T/) as string,
          activate: false,
        },
      });
    });
  });

  it('starts from a new promotion with a collection as the anchor, then opens the promotion', async () => {
    const calls: { url: string; body: unknown }[] = [];
    render(
      [
        'merchandising:read',
        'merchandising:write',
        'collections:read',
        'discounts:read',
        'discounts:write',
      ],
      calls,
      '/promotions/new',
    );
    await userEvent.click(await screen.findByRole('button', { name: 'Create bundle offer' }));
    const dialog = await screen.findByRole('dialog', {
      name: 'Create bundle offer from relations',
    });
    const next = () => within(dialog).getByRole('button', { name: 'Next' });
    expect(within(dialog).getByRole('combobox', { name: 'Product' })).toBeTruthy();
    expect(next()).toBeDisabled();
    await userEvent.click(
      within(dialog).getByRole('radio', { name: 'Every product in a collection' }),
    );
    await userEvent.type(within(dialog).getByRole('combobox', { name: 'Collection' }), 'wed');
    await userEvent.click(await screen.findByRole('option', { name: /Wedding/ }));
    // The collection names the anchor group until someone types another name.
    expect(within(dialog).getByRole('textbox', { name: 'Name of the anchor group' })).toHaveValue(
      'Wedding',
    );
    await userEvent.click(next());
    const group = await within(dialog).findByRole('region', { name: 'Group 1' });
    await userEvent.click(within(group).getByRole('checkbox'));
    await userEvent.click(within(group).getByRole('checkbox', { name: 'Silk tie' }));
    for (let step = 0; step < 3; step += 1) await userEvent.click(next());
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save as draft' }));
    await waitFor(() => {
      expect(calls.some((call) => call.url.startsWith('/env/api/promotion/prm_1'))).toBe(true);
    });
    expect(
      calls.find((call) => call.url === '/env/api/merchandising/bundle-offer')?.body,
    ).toMatchObject({
      name: 'Wedding',
      anchor: { kind: 'collection', collection_id: 'col_wedding' },
      anchor_label: 'Wedding',
      groups: [{ product_ids: ['prd_tie'], label: 'Silk tie' }],
    });
  });

  it('cannot create the promotion without discounts:write', async () => {
    render(['merchandising:read', 'merchandising:write', 'products:read'], []);
    const dialog = await openWizard();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Next' }));
    const group = await within(dialog).findByRole('region', { name: 'Group 1' });
    await userEvent.click(within(group).getByRole('checkbox'));
    await userEvent.click(within(group).getByRole('checkbox', { name: 'Silk tie' }));
    for (let step = 0; step < 3; step += 1) {
      await userEvent.click(within(dialog).getByRole('button', { name: 'Next' }));
    }
    expect(within(dialog).getByText(/needs the discounts:write permission/)).toBeTruthy();
    expect(within(dialog).getByRole('button', { name: 'Activate' }).hasAttribute('disabled')).toBe(
      true,
    );
  });
});
