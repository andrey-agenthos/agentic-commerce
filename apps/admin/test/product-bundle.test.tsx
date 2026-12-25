import type { Bundle, BundleChoiceGroup } from '@commerce/contracts';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { bundleMargin } from '../src/features/merchandising';
import { renderDashboard } from './dashboard-fixture';
import { json, listItem, page, product, variant } from './products-fixture';

const CHANNEL = 'chn_pl_prod';
const PERMISSIONS = ['products:read', 'products:write', 'products:read_cost', 'inventory:read'];
const shirt = variant(11, { id: 'var_shirt', display_name: 'Shirt', sku: 'SHIRT' });
const tie = variant(12, { id: 'var_tie', display_name: 'Tie', sku: 'TIE' });
const belt = variant(13, { id: 'var_belt', display_name: 'Belt', sku: 'BELT' });
const ITEMS = [shirt, tie, belt];

const component = (id: string, extra: Record<string, unknown> = {}) => ({
  id: `bco_${id}`,
  component_variant_id: id,
  choice_group_id: null,
  quantity: 1,
  is_optional: false,
  default_selected: true,
  optional_price_deltas: {},
  allocation_weight: null,
  sort_order: 0,
  ...extra,
});

const GROUP = {
  id: 'bcg_1',
  bundle_product_id: 'prd_1',
  name: 'Belts',
  description: null,
  option_source: 'variants' as const,
  option_variant_ids: ['var_belt'],
  option_product_id: null,
  option_selector: null as Record<string, unknown> | null,
  min_choices: 1,
  max_choices: 2,
  allow_duplicates: true,
  option_surcharges: {},
  sort_order: 0,
  translations: [] as BundleChoiceGroup['translations'],
  version: 3,
};

const bundle = (extra: Partial<Bundle> = {}): Bundle => ({
  definition: {
    product_id: 'prd_1',
    bundle_kind: 'fixed',
    price_strategy: 'fixed_price',
    discount_percent: null,
    discount_amounts: {},
    price_rounding: 'none',
    allocation_method: 'list_price',
    return_policy: 'per_component',
    ship_together: true,
    show_components_on_documents: true,
    discountable: true,
    components_count: 2,
    min_margin_percent: '80',
    price_managed: false,
    version: 7,
  },
  choice_groups: [GROUP],
  variants: [
    {
      variant_id: 'var_1',
      components: [component('var_shirt', { quantity: 2 }), component('var_tie')],
      prices: [
        {
          channel_id: CHANNEL,
          currency: 'PLN',
          unit_price: '50.00',
          compare_at: '59.97',
          savings: '9.97',
          allocation: [
            { variant_id: 'var_shirt', quantity: 2, amount: '33.33' },
            { variant_id: 'var_tie', quantity: 1, amount: '16.67' },
          ],
        },
      ],
    },
  ],
  ...extra,
});

type Sent = { method: string; path: string; body: unknown };

function render(
  state: { bundle: Bundle; price?: string },
  permissions = PERMISSIONS,
  kind = 'bundle',
) {
  const sent: Sent[] = [];
  renderDashboard('/demo/webshop/production/products/prd_1', {
    permissions,
    handle: (url, init) => {
      const { pathname, searchParams } = new URL(url, 'http://x');
      if (!pathname.startsWith('/env/api/') || pathname.startsWith('/env/api/dashboard')) {
        return undefined;
      }
      const path = pathname.slice('/env/api'.length);
      const method = init?.method ?? 'GET';
      if (method !== 'GET' && path.includes('bundle')) {
        sent.push({ method, path, body: JSON.parse(init?.body as string) as unknown });
      }
      if (path === '/product/prd_1') {
        const own = variant(1);
        const listing = own.channel_listings[0];
        if (state.price && listing) {
          own.channel_listings = [{ ...listing, price: state.price }];
        }
        return json(
          200,
          product(
            {
              product_type: {
                id: 'pty_1',
                name: 'Set',
                kind: kind as 'bundle',
                has_variants: false,
              },
            },
            [own],
          ),
        );
      }
      if (path === '/product/prd_1/bundle') {
        return json(200, method === 'GET' ? state.bundle : state.bundle.definition);
      }
      if (path === '/variant/var_1/bundle-components') return json(200, { components: [] });
      if (path === '/variant/var_1/bundle-availability') {
        return json(200, {
          available_quantity: 4,
          is_available: true,
          limiting_component: 'var_tie',
        });
      }
      if (path === '/variant') {
        const search = searchParams.get('search');
        return json(
          200,
          page(
            search === null
              ? ITEMS
              : ITEMS.filter((item) => item.display_name.toLowerCase().includes(search)),
          ),
        );
      }
      if (path === '/product' && searchParams.get('filter')?.includes('prd_belts')) {
        return json(200, page([listItem(9, { id: 'prd_belts', name: 'Leather belts' })]));
      }
      if (path === '/promotion/validate-predicate') {
        return json(200, { valid: true, errors: [], warnings: [], normalized: null });
      }
      if (path.startsWith('/bundle-choice-group')) return json(200, GROUP);
      return json(404, { errors: [{ code: 'NOT_FOUND', message: 'x', message_key: 'x' }] });
    },
  });
  return sent;
}

const card = async () =>
  within(
    (await screen.findByRole('heading', { name: 'Bundle' })).closest('section') as HTMLElement,
  );

describe('bundle card of the product editor (F11 §12.2)', () => {
  it('shows the items, choice groups, price, margin and stock', async () => {
    render({ bundle: bundle() });
    const view = await card();
    expect(await view.findByText('2 × Shirt')).toBeInTheDocument();
    expect(view.getByText('1 × Tie')).toBeInTheDocument();
    expect(view.getByText(/Choose 1 to 2 from 1 option/)).toBeInTheDocument();
    expect(view.getByText('Not added to the items yet')).toBeInTheDocument();
    // 50.00 for items that cost 3 × 5.00.
    expect(view.getByText('70%')).toBeInTheDocument();
    expect(view.getByText('Below the lowest margin')).toBeInTheDocument();
    expect(await view.findByText('limited by Tie')).toBeInTheDocument();
  });

  it('is only there for bundles, and read-only without products:write', async () => {
    render({ bundle: bundle() }, ['products:read']);
    const view = await card();
    expect(await view.findByText('2 × Shirt')).toBeInTheDocument();
    expect(view.queryByRole('button', { name: 'Edit items' })).not.toBeInTheDocument();
    expect(view.queryByText('Margin')).not.toBeInTheDocument();
    expect(view.queryByText('Available')).not.toBeInTheDocument();
  });

  it('is not on other products', async () => {
    render({ bundle: bundle() }, PERMISSIONS, 'standard');
    expect(await screen.findByDisplayValue('Classic Tee')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Bundle' })).not.toBeInTheDocument();
  });

  it('adds a product and a choice group over the page and keeps unsaved product fields', async () => {
    const user = userEvent.setup();
    const sent = render({ bundle: bundle() });
    const name = await screen.findByDisplayValue('Classic Tee');
    await user.type(name, ' set');
    const view = await card();
    await user.click(await view.findByRole('button', { name: 'Edit items' }));
    const dialog = within(await screen.findByRole('dialog'));
    await user.type(dialog.getByRole('combobox', { name: 'Add a product' }), 'belt');
    await user.click(await dialog.findByRole('option', { name: /Belt/ }));
    const quantity = dialog.getByLabelText('Quantity of Belt');
    await user.clear(quantity);
    await user.click(dialog.getByRole('button', { name: 'Save' }));
    expect(dialog.getByRole('alert')).toHaveTextContent('Enter quantities from 1 to 100.');
    await user.type(quantity, '3');
    await user.click(dialog.getByRole('button', { name: 'Remove Tie' }));
    await user.click(dialog.getByRole('button', { name: 'Move Belt up' }));
    await user.click(dialog.getByRole('checkbox', { name: 'Optional: Belt' }));
    await user.type(dialog.getByLabelText('Price change without Belt (Poland, PLN)'), '-5,50');
    await user.click(dialog.getByRole('combobox', { name: 'Add a choice group' }));
    await user.click(await screen.findByRole('option', { name: 'Belts' }));
    await user.click(dialog.getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
    expect(sent).toEqual([
      {
        method: 'PUT',
        path: '/variant/var_1/bundle-components',
        body: {
          components: [
            expect.objectContaining({
              component_variant_id: 'var_belt',
              quantity: 3,
              is_optional: true,
              optional_price_deltas: { [CHANNEL]: '-5.50' },
            }),
            expect.objectContaining({ component_variant_id: 'var_shirt', quantity: 2 }),
            expect.objectContaining({ choice_group_id: 'bcg_1', quantity: 1 }),
          ],
        },
      },
    ]);
    expect(name).toHaveValue('Classic Tee set');
  });

  it('changes the price strategy with a discount per channel', async () => {
    const user = userEvent.setup();
    const state: { bundle: Bundle; price?: string } = { bundle: bundle() };
    const sent = render(state);
    await user.type(await screen.findByDisplayValue('5.00'), '1');
    await user.click(await (await card()).findByRole('button', { name: 'Edit settings' }));
    const dialog = within(await screen.findByRole('dialog'));
    await user.click(dialog.getByRole('radio', { name: 'Sum minus an amount' }));
    await user.click(dialog.getByRole('button', { name: 'Save' }));
    expect(dialog.getByRole('alert')).toHaveTextContent('Enter an amount for each channel.');
    await user.type(dialog.getByLabelText('Discount in Poland, PLN'), '10');
    await user.click(dialog.getByRole('switch', { name: 'Ship the items together' }));
    state.price = '49.97';
    await user.click(dialog.getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(sent).toHaveLength(1);
    });
    expect(sent[0]).toMatchObject({
      method: 'PATCH',
      path: '/product/prd_1/bundle',
      body: {
        price_strategy: 'sum_minus_amount',
        discount_amounts: { [CHANNEL]: '10' },
        ship_together: false,
        expected_version: 7,
      },
    });
    // The price that now follows the items is in the pricing table; the typed cost stays.
    expect(await screen.findByDisplayValue('49.97')).toBeInTheDocument();
    expect(screen.getByDisplayValue('5.001')).toBeInTheDocument();
  });

  it('creates a choice group and refuses limits that contradict', async () => {
    const user = userEvent.setup();
    const sent = render({ bundle: bundle({ choice_groups: [] }) });
    await user.click(await (await card()).findByRole('button', { name: 'New choice group' }));
    const dialog = within(await screen.findByRole('dialog'));
    await user.type(dialog.getByLabelText('Name'), 'Any tie');
    await user.click(dialog.getByRole('button', { name: 'Save' }));
    expect(dialog.getByRole('alert')).toHaveTextContent('Choose at least one option.');
    await user.type(dialog.getByRole('combobox', { name: 'Products to choose from' }), 'tie');
    await user.click(await dialog.findByRole('option', { name: /Tie/ }));
    await user.click(dialog.getByRole('combobox', { name: 'At least' }));
    await user.click(await screen.findByRole('option', { name: '2' }));
    await user.click(dialog.getByRole('button', { name: 'Save' }));
    expect(dialog.getByRole('alert')).toHaveTextContent('“At most” must be the same as');
    await user.click(dialog.getByRole('combobox', { name: 'At most' }));
    await user.click(await screen.findByRole('option', { name: '2' }));
    await user.type(dialog.getByLabelText('Extra charge for Tie (Poland)'), '5');
    await user.click(dialog.getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(sent).toHaveLength(1);
    });
    expect(sent[0]).toMatchObject({
      method: 'POST',
      path: '/bundle-choice-group',
      body: {
        bundle_product_id: 'prd_1',
        name: 'Any tie',
        option_variant_ids: ['var_tie'],
        min_choices: 2,
        max_choices: 2,
        option_surcharges: { var_tie: { [CHANNEL]: '5' } },
      },
    });
  });

  it('takes the options from conditions and translates the group', async () => {
    const user = userEvent.setup();
    const group = {
      ...GROUP,
      option_source: 'selector' as const,
      option_variant_ids: [],
      option_selector: { field: 'product', op: 'in', value: ['prd_belts'] },
      translations: [
        {
          locale: 'pl',
          name: 'Paski',
          description: null,
          status: 'published' as const,
          translated_by: 'human' as const,
          is_outdated: true,
        },
      ],
    };
    const sent = render({ bundle: bundle({ choice_groups: [group] }) });
    const view = await card();
    expect(
      await view.findByText(/Choose 1 to 2 from Products that match conditions/),
    ).toBeInTheDocument();
    await user.click(view.getByRole('button', { name: 'Edit Belts' }));
    const dialog = within(await screen.findByRole('dialog'));
    // The saved condition holds an id; its name is looked up.
    expect(await dialog.findByText('Leather belts')).toBeInTheDocument();
    expect(dialog.getByText('Outdated')).toBeInTheDocument();
    const name = dialog.getByDisplayValue('Paski');
    await user.clear(name);
    await user.type(name, 'Pasek');
    await user.click(dialog.getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(sent).toHaveLength(1);
    });
    expect(sent[0]).toMatchObject({
      method: 'PATCH',
      path: '/bundle-choice-group/bcg_1',
      body: {
        option_source: 'selector',
        option_variant_ids: [],
        option_product_id: null,
        option_selector: { field: 'product', op: 'in', value: ['prd_belts'] },
        translations: [{ locale: 'pl', name: 'Pasek', description: null }],
      },
    });
  });

  it('makes a price that follows the items read-only in the pricing table', async () => {
    const base = bundle();
    render({ bundle: { ...base, definition: { ...base.definition, price_managed: true } } });
    expect(
      await screen.findByText(/The price follows the items of the bundle/),
    ).toBeInTheDocument();
    expect(screen.getByLabelText(/^Price: Poland/)).toBeDisabled();
    expect(screen.getByLabelText(/^Cost: Poland/)).toBeEnabled();
  });

  it('does not guess a margin while a cost is unknown', () => {
    const price = bundle().variants[0]?.prices[0];
    if (!price) throw new Error('No price');
    expect(bundleMargin(price, new Map([[shirt.id, shirt]]))).toBeNull();
  });
});
