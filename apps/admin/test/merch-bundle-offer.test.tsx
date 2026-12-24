import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { renderDashboard } from './dashboard-fixture';
import { listItem, page, product } from './products-fixture';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
const BASE = '/demo/webshop/production';
const money = (amount: string) => ({ amount, currency: 'PLN' });
const evidence = { attach_rate: 0.25, lift: 2.5, co_orders: 12 };

function render(permissions: string[], calls: { url: string; body: unknown }[]) {
  return renderDashboard(`${BASE}/merchandising/relations`, {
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
        return json(200, { promotion: { id: 'prm_1', name: 'Suit and tie' }, relation_ids: [] });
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
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save as draft' }));
    await waitFor(() => {
      expect(calls.at(-1)).toMatchObject({
        url: '/env/api/merchandising/bundle-offer',
        body: {
          name: 'Navy suit',
          anchor: { kind: 'product', product_id: 'prd_suit' },
          groups: [{ product_ids: ['prd_tie'], label: 'Silk tie' }],
          reward: { kind: 'percent_all', percent: 5 },
          channel_ids: [],
          combines_with_catalogue: false,
          storefront_label: 'Save 5 %',
          placements: ['pdp_bundle_offer', 'cart_fbt'],
          activate: false,
        },
      });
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
