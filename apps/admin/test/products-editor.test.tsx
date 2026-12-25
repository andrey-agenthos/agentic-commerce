import type { Product } from '@commerce/contracts';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { renderDashboard } from './dashboard-fixture';
import { PRODUCT_TYPE, attributeValue, json, page, product, variant } from './products-fixture';

type Sent = {
  method: string;
  path: string;
  search: URLSearchParams;
  body: Record<string, unknown>;
  headers: Headers;
};

const ALL = [
  'products:read',
  'products:write',
  'products:publish',
  'products:delete',
  'products:read_cost',
  'product_types:read',
  'attributes:read',
];
const BASE = '/demo/webshop/production';
const SINGLE = { ...PRODUCT_TYPE, has_variants: false, variant_attributes: [] };

function render(
  path: string,
  handle: (sent: Sent) => Response | undefined,
  permissions: string[] = ALL,
) {
  const sent: Sent[] = [];
  const view = renderDashboard(path, {
    permissions,
    handle: (url, init) => {
      const full = new URL(url, 'http://x');
      if (!full.pathname.startsWith('/env/api/')) return undefined;
      if (full.pathname.startsWith('/env/api/dashboard')) return undefined;
      const entry: Sent = {
        method: init?.method ?? 'GET',
        path: full.pathname,
        search: full.searchParams,
        body:
          typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : {},
        headers: new Headers(init?.headers),
      };
      sent.push(entry);
      return (
        handle(entry) ??
        json(404, { errors: [{ code: 'NOT_FOUND', message: 'x', message_key: 'x' }] })
      );
    },
  });
  return { ...view, sent };
}

const single = (extra: Partial<Product> = {}) => product(extra);
const multi = () =>
  product(
    { product_type: { id: 'pty_1', name: 'Apparel', kind: 'standard', has_variants: true } },
    [variant(1), variant(2)],
  );

describe('product editor', () => {
  it('saves the changed product fields with expected_version', async () => {
    const user = userEvent.setup();
    let current = single();
    const view = render(`${BASE}/products/prd_1`, (sent) => {
      if (sent.path === '/env/api/product/prd_1' && sent.method === 'GET')
        return json(200, current);
      if (sent.path === '/env/api/product/prd_1' && sent.method === 'PATCH') {
        current = { ...current, name: String(sent.body['name']), version: current.version + 1 };
        return json(200, { ...current, warnings: [] });
      }
      return undefined;
    });
    const name = await screen.findByLabelText('Name');
    await user.clear(name);
    await user.type(name, 'Classic Tee 2');
    await user.click(await screen.findByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(view.sent.some((item) => item.method === 'PATCH')).toBe(true);
    });
    const patch = view.sent.find((item) => item.method === 'PATCH');
    expect(patch?.body).toMatchObject({ name: 'Classic Tee 2', expected_version: 4 });
    expect(patch?.body).not.toHaveProperty('slug');
  });

  it('merges a concurrent change and retries after a CONFLICT', async () => {
    const user = userEvent.setup();
    const latest = single({ version: 5, brand: 'brd_9' });
    const patches: Sent[] = [];
    const view = render(`${BASE}/products/prd_1`, (sent) => {
      if (sent.path === '/env/api/product/prd_1' && sent.method === 'PATCH') {
        patches.push(sent);
        if (patches.length === 1) {
          return json(409, { errors: [{ code: 'CONFLICT', message: 'stale', message_key: 'x' }] });
        }
        return json(200, { ...latest, name: 'Renamed', version: 6, warnings: [] });
      }
      if (sent.path === '/env/api/product/prd_1') {
        return json(200, patches.length === 0 ? single() : latest);
      }
      return undefined;
    });
    const name = await screen.findByLabelText('Name');
    await user.clear(name);
    await user.type(name, 'Renamed');
    await user.click(await screen.findByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(patches).toHaveLength(2);
    });
    expect(patches[0]?.body['expected_version']).toBe(4);
    expect(patches[1]?.body['expected_version']).toBe(5);
    expect(patches[1]?.body['name']).toBe('Renamed');
    expect(view.sent.length).toBeGreaterThan(2);
  });

  it('creates a product after picking a type, then opens it', async () => {
    const user = userEvent.setup();
    const created = single({ id: 'prd_9', name: 'Fresh', version: 1 });
    const view = render(`${BASE}/products/new?type=pty_1`, (sent) => {
      if (sent.path === '/env/api/product-type/pty_1') return json(200, SINGLE);
      if (sent.path === '/env/api/product' && sent.method === 'POST')
        return json(201, { ...created, warnings: [] });
      if (sent.path === '/env/api/product/prd_9') return json(200, created);
      return undefined;
    });
    await user.type(await screen.findByLabelText('Name'), 'Fresh');
    await user.click(await screen.findByRole('button', { name: 'Create' }));
    await waitFor(() => {
      expect(view.sent.some((item) => item.method === 'POST')).toBe(true);
    });
    const post = view.sent.find(
      (item) => item.method === 'POST' && item.path === '/env/api/product',
    );
    expect(post?.body).toMatchObject({ name: 'Fresh', product_type: 'pty_1', status: 'draft' });
    expect(post?.headers.get('Idempotency-Key')).toBeTruthy();
    expect(await screen.findByRole('heading', { name: 'Fresh' })).toBeTruthy();
  });

  it('starts the create flow with the product type picker', async () => {
    const user = userEvent.setup();
    render(`${BASE}/products/new`, (sent) => {
      if (sent.path === '/env/api/product-type') return json(200, page([SINGLE]));
      if (sent.path === '/env/api/product-type/pty_1') return json(200, SINGLE);
      return undefined;
    });
    await user.click(await screen.findByText('Apparel'));
    expect(await screen.findByLabelText('Name')).toBeTruthy();
  });

  it('keeps the availability card read-only without products:publish', async () => {
    render(
      `${BASE}/products/prd_1`,
      (sent) => (sent.path === '/env/api/product/prd_1' ? json(200, single()) : undefined),
      ['products:read', 'products:write', 'product_types:read'],
    );
    expect(await screen.findByText('You don’t have permission to publish products.')).toBeTruthy();
  });
});

describe('variants grid', () => {
  it('sends only the edited cells as bulk updates', async () => {
    const user = userEvent.setup();
    const view = render(`${BASE}/products/prd_1`, (sent) => {
      if (sent.path === '/env/api/product/prd_1' && sent.method === 'GET')
        return json(200, multi());
      if (
        sent.path === '/env/api/variant/bulk-update' ||
        sent.path === '/env/api/variant-channel-listing/bulk-update'
      ) {
        const items = sent.body['items'] as unknown[];
        return json(200, {
          results: items.map((_, index) => ({
            id: `r${String(index)}`,
            status: 'ok',
            error: null,
          })),
          ok: items.length,
          failed: 0,
          bulk_operation: null,
        });
      }
      return undefined;
    });
    const sku = await screen.findByLabelText('SKU of Red / 2');
    await user.clear(sku);
    await user.type(sku, 'NEW-2');
    const price = screen.getByLabelText('Price of Red / 1');
    await user.clear(price);
    await user.type(price, '24.50');
    expect(await screen.findByText('2 cells changed')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Save variants' }));
    await waitFor(() => {
      expect(
        view.sent.some((item) => item.path === '/env/api/variant-channel-listing/bulk-update'),
      ).toBe(true);
    });
    const update = view.sent.find((item) => item.path === '/env/api/variant/bulk-update');
    expect(update?.body['items']).toEqual([{ id: 'var_2', expected_version: 1, sku: 'NEW-2' }]);
    const prices = view.sent.find(
      (item) => item.path === '/env/api/variant-channel-listing/bulk-update',
    );
    expect(prices?.body['items']).toEqual([
      expect.objectContaining({ variant: 'var_1', channel: 'chn_pl_prod', price: '24.50' }),
    ]);
  });

  it('shows a row error from a failed bulk item and keeps the edit', async () => {
    const user = userEvent.setup();
    render(`${BASE}/products/prd_1`, (sent) => {
      if (sent.path === '/env/api/product/prd_1') return json(200, multi());
      if (sent.path === '/env/api/variant/bulk-update')
        return json(200, {
          results: [
            {
              id: 'var_2',
              status: 'failed',
              error: { code: 'SKU_CONFLICT', message: 'SKU is used' },
            },
          ],
          ok: 0,
          failed: 1,
          bulk_operation: null,
        });
      return undefined;
    });
    const sku = await screen.findByLabelText('SKU of Red / 2');
    await user.clear(sku);
    await user.type(sku, 'DUP');
    await user.click(screen.getByRole('button', { name: 'Save variants' }));
    expect(await screen.findByText('SKU is used')).toBeTruthy();
    expect(screen.getByLabelText<HTMLInputElement>('SKU of Red / 2').value).toBe('DUP');
  });
});

describe('generate variants modal', () => {
  it('reviews the dry run, excludes a row and creates the rest', async () => {
    const user = userEvent.setup();
    const generated: Sent[] = [];
    const plan = [
      {
        combo: [
          {
            attribute: 'att_color',
            attribute_name: 'Color',
            value: 'val_red',
            value_name: 'Red',
            is_new: false,
          },
        ],
        action: 'create',
        sku: 'TEE-RED',
        name: 'Red',
        error: null,
      },
      {
        combo: [
          {
            attribute: 'att_color',
            attribute_name: 'Color',
            value: 'val_blue',
            value_name: 'Blue',
            is_new: false,
          },
        ],
        action: 'create',
        sku: 'TEE-BLUE',
        name: 'Blue',
        error: null,
      },
    ];
    render(`${BASE}/products/prd_1`, (sent) => {
      if (sent.path === '/env/api/product/prd_1') return json(200, multi());
      if (sent.path === '/env/api/product-type/pty_1')
        return json(200, {
          ...PRODUCT_TYPE,
          variant_attributes: PRODUCT_TYPE.variant_attributes.slice(0, 1),
        });
      if (sent.path === '/env/api/attribute-value')
        return json(
          200,
          page([attributeValue('val_red', 'Red'), attributeValue('val_blue', 'Blue')]),
        );
      if (sent.path === '/env/api/product/variants-generate') {
        generated.push(sent);
        const dry = sent.body['dry_run'] === true;
        return json(200, {
          dry_run: dry,
          plan,
          summary: { create: 2, skip_existing: 0, error: 0 },
          new_values: [],
          created: dry ? [] : ['var_7'],
          skipped: [],
          bulk_operation: null,
        });
      }
      return undefined;
    });
    await user.click(await screen.findByRole('button', { name: 'Generate variants' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(await within(dialog).findByLabelText('Red'));
    await user.click(within(dialog).getByLabelText('Blue'));
    expect(within(dialog).getByText('2 combinations')).toBeTruthy();
    await user.click(within(dialog).getByRole('button', { name: 'Next' }));
    await user.click(within(dialog).getByRole('button', { name: 'Next' }));
    expect(await within(dialog).findByText('TEE-BLUE')).toBeTruthy();
    expect(generated[0]?.body).toMatchObject({ dry_run: true, product: 'prd_1' });
    await user.click(within(dialog).getByLabelText('Include Blue'));
    await user.click(within(dialog).getByRole('button', { name: 'Create 1 variants' }));
    await waitFor(() => {
      expect(generated).toHaveLength(2);
    });
    expect(generated[1]?.body).toMatchObject({ dry_run: false, exclude: ['TEE-BLUE'] });
    expect(await within(dialog).findByText('1 variants created.')).toBeTruthy();
  });

  it('tells the user when the run went to a bulk operation', async () => {
    const user = userEvent.setup();
    render(`${BASE}/products/prd_1`, (sent) => {
      if (sent.path === '/env/api/product/prd_1') return json(200, multi());
      if (sent.path === '/env/api/product-type/pty_1')
        return json(200, {
          ...PRODUCT_TYPE,
          variant_attributes: PRODUCT_TYPE.variant_attributes.slice(0, 1),
        });
      if (sent.path === '/env/api/attribute-value')
        return json(200, page([attributeValue('val_red', 'Red')]));
      if (sent.path === '/env/api/product/variants-generate')
        return json(200, {
          dry_run: sent.body['dry_run'] === true,
          plan: [
            {
              combo: [
                {
                  attribute: 'att_color',
                  attribute_name: 'Color',
                  value: 'val_red',
                  value_name: 'Red',
                  is_new: false,
                },
              ],
              action: 'create',
              sku: 'TEE-RED',
              name: null,
              error: null,
            },
          ],
          summary: { create: 1, skip_existing: 0, error: 0 },
          new_values: [],
          created: [],
          skipped: [],
          bulk_operation: sent.body['dry_run'] === true ? null : 'bop_1',
        });
      return undefined;
    });
    await user.click(await screen.findByRole('button', { name: 'Generate variants' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(await within(dialog).findByLabelText('Red'));
    await user.click(within(dialog).getByRole('button', { name: 'Next' }));
    await user.click(within(dialog).getByRole('button', { name: 'Next' }));
    await user.click(await within(dialog).findByRole('button', { name: 'Create 1 variants' }));
    expect(await within(dialog).findByText(/in the background/)).toBeTruthy();
  });
});

describe('variant page', () => {
  it('shows the variant, saves a change and lists its siblings', async () => {
    const user = userEvent.setup();
    const two = multi();
    let current = two.variants[0] ?? variant(1);
    const view = render(`${BASE}/products/prd_1/variants/var_1`, (sent) => {
      if (sent.path === '/env/api/product/prd_1') return json(200, two);
      if (sent.path === '/env/api/variant/var_1' && sent.method === 'PATCH') {
        current = { ...current, name: String(sent.body['name']), version: 2 };
        return json(200, { ...current, warnings: [] });
      }
      if (sent.path === '/env/api/variant/var_1') return json(200, current);
      return undefined;
    });
    expect(await screen.findByRole('heading', { name: 'Red / 1' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Red / 2' })).toBeTruthy();
    const name = screen.getByLabelText('Name');
    await user.clear(name);
    await user.type(name, 'Crimson');
    await user.click(await screen.findByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(view.sent.some((item) => item.method === 'PATCH')).toBe(true);
    });
    expect(view.sent.find((item) => item.method === 'PATCH')?.body).toMatchObject({
      name: 'Crimson',
      expected_version: 1,
    });
  });
});
