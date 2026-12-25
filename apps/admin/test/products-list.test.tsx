import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { mapProductFilters } from '../src/features/products';
import { renderDashboard } from './dashboard-fixture';
import { PRODUCT_TYPE, json, listItem, page } from './products-fixture';

type Sent = { method: string; url: URL; body: Record<string, unknown> };

function render(
  path: string,
  permissions: string[],
  handle: (sent: Sent) => Response | undefined = () => undefined,
) {
  const sent: Sent[] = [];
  const view = renderDashboard(path, {
    permissions,
    handle: (url, init) => {
      const full = new URL(url, 'http://x');
      if (
        !full.pathname.startsWith('/env/api/product') &&
        !full.pathname.startsWith('/env/api/variant')
      )
        return undefined;
      const entry: Sent = {
        method: init?.method ?? 'GET',
        url: full,
        body:
          typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : {},
      };
      sent.push(entry);
      const custom = handle(entry);
      if (custom) return custom;
      if (full.pathname === '/env/api/product-type') return json(200, page([PRODUCT_TYPE]));
      if (full.pathname === '/env/api/product')
        return json(200, page([listItem(1), listItem(2, { missing_required_count: 2 })], 2));
      return json(404, { errors: [{ code: 'NOT_FOUND', message: 'x', message_key: 'x' }] });
    },
  });
  return { ...view, sent };
}

const BASE = '/demo/webshop/production';
const ALL = [
  'products:read',
  'products:write',
  'products:publish',
  'products:delete',
  'product_types:read',
];

describe('catalog filter mapping', () => {
  it('keeps scalar chips and builds catalog_filter for the rest', () => {
    const result = mapProductFilters(
      [
        { field: 'status', op: 'in', value: ['draft'] },
        { field: 'catalog.missing', op: 'in', value: ['media', 'gtin'] },
        { field: 'catalog.price', op: 'between', value: ['10', '20'] },
        { field: 'catalog.on_sale', op: 'eq', value: true },
        { field: 'catalog.availability', op: 'in', value: ['hidden'] },
        { field: 'catalog.categories', op: 'in', value: ['cat_1'] },
      ],
      { channel: 'pl' },
    );
    expect(result.filter).toEqual([{ field: 'status', op: 'in', value: ['draft'] }]);
    expect(JSON.parse(String(result.extra['catalog_filter']))).toEqual({
      missing: ['media', 'gtin'],
      price: { channel: 'pl', kind: 'effective', gte: '10', lte: '20' },
      on_sale: { channel: 'pl', value: true },
      channel_availability: { channel: 'pl', state: ['hidden'] },
      categories: { ids: ['cat_1'], include_descendants: true, match: 'primary_or_additional' },
    });
  });

  it('leaves out channel filters when no channel is selected', () => {
    const result = mapProductFilters([{ field: 'catalog.on_sale', op: 'eq', value: true }], {
      channel: undefined,
    });
    expect(result.extra).toEqual({});
  });
});

describe('products navigation (F07.12)', () => {
  it('opens the product list from the sidebar for products:read', async () => {
    const user = userEvent.setup();
    const { router } = render(BASE, ['products:read']);
    const nav = within(await screen.findByRole('navigation', { name: 'Main navigation' }));
    await user.click(nav.getByRole('link', { name: 'Products' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Products' })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe(`${BASE}/products`);
    expect(await screen.findByRole('link', { name: 'Classic Tee 1' })).toHaveAttribute(
      'href',
      `${BASE}/products/prd_1`,
    );
  });

  it('shows the 403 page without products:read', async () => {
    render(`${BASE}/products`, ['orders:read']);
    expect(await screen.findByText(/don't have access/)).toBeInTheDocument();
  });
});

describe('product list', () => {
  it('renders the default columns for the selected channel', async () => {
    render(`${BASE}/products?channel=pl`, ALL);
    const grid = await screen.findByRole('grid', { name: 'Products table' });
    await within(grid).findByText('Classic Tee 1');
    expect(within(grid).getAllByText('Available').length).toBeGreaterThan(0);
    expect(within(grid).getAllByText(/19\.99/).length).toBeGreaterThan(0);
    expect(within(grid).getAllByText('Apparel')).toHaveLength(2);
    expect(within(grid).getByText('2 missing')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Create product' })).toHaveAttribute(
      'href',
      `${BASE}/products/new`,
    );
  });

  it('shows 1/1 published without a channel and sends the status tab as a filter', async () => {
    const user = userEvent.setup();
    const view = render(`${BASE}/products`, ALL);
    await screen.findByText('Classic Tee 1');
    expect(screen.getAllByText('1/1 published').length).toBeGreaterThan(0);
    await user.click(screen.getByRole('tab', { name: /^Draft/ }));
    await waitFor(() => {
      expect(view.sent.at(-1)?.url.searchParams.get('filter')).toBe('{"status":{"in":["draft"]}}');
    });
    await user.click(screen.getByRole('tab', { name: /^Missing info/ }));
    await waitFor(() => {
      expect(
        view.sent.some(
          (s) => s.url.searchParams.get('filter') === '{"missing_required_count":{"gt":0}}',
        ),
      ).toBe(true);
    });
    expect(screen.getByRole('tab', { name: /^Missing info/ })).toHaveAttribute(
      'aria-selected',
      'true',
    );
  });

  it('sends the catalog filter built from a filter chip', async () => {
    const user = userEvent.setup();
    const view = render(`${BASE}/products?channel=pl`, ALL);
    await screen.findByText('Classic Tee 1');
    await user.click(screen.getByRole('button', { name: 'Filter' }));
    await user.click(screen.getByRole('button', { name: 'Missing information' }));
    await user.click(screen.getByRole('checkbox', { name: 'Media' }));
    await user.click(screen.getByRole('button', { name: 'Apply' }));
    await waitFor(() => {
      expect(
        view.sent.some((s) => s.url.searchParams.get('catalog_filter') === '{"missing":["media"]}'),
      ).toBe(true);
    });
  });

  it('adjusts prices of the selection with a preview and reports failures', async () => {
    const user = userEvent.setup();
    const view = render(`${BASE}/products?channel=pl`, ALL, ({ url, body }) => {
      if (url.pathname !== '/env/api/product/bulk-update') return undefined;
      const dry = body['dry_run'] === true;
      return json(200, {
        results: [
          { id: 'prd_1', status: 'ok', error: null },
          dry
            ? { id: 'prd_2', status: 'ok', error: null }
            : {
                id: 'prd_2',
                status: 'failed',
                error: { code: 'PRICE_BELOW_ZERO', message: 'Price below zero' },
              },
        ],
        ok: dry ? 2 : 1,
        failed: dry ? 0 : 1,
        bulk_operation: null,
      });
    });
    await screen.findByText('Classic Tee 1');
    await user.click(screen.getByRole('checkbox', { name: 'Select all rows on this page' }));
    await user.click(screen.getByRole('button', { name: 'Adjust prices…' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('button', { name: 'Apply' })).toBeDisabled();
    await user.type(within(dialog).getByLabelText('Value'), '-10');
    await user.click(within(dialog).getByRole('button', { name: 'Preview' }));
    expect(await within(dialog).findByText('2 would change, 0 would fail.')).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Apply' }));
    expect(await within(dialog).findByText('1 updated, 1 failed')).toBeInTheDocument();
    const applied = view.sent
      .filter((s) => s.url.pathname === '/env/api/product/bulk-update')
      .at(-1);
    expect(applied?.body).toMatchObject({
      ids: ['prd_1', 'prd_2'],
      operations: [
        {
          op: 'adjust_price',
          channel: 'chn_pl_prod',
          mode: 'percent',
          value: '-10',
          rounding: 'none',
          apply_to: 'price',
        },
      ],
    });
    await user.click(within(dialog).getByRole('button', { name: 'View details' }));
    expect(within(dialog).getByText('Classic Tee 2: Price below zero')).toBeInTheDocument();
  });

  it('moves the selection to Trash after a confirmation', async () => {
    const user = userEvent.setup();
    const view = render(`${BASE}/products`, ALL, ({ url }) =>
      url.pathname === '/env/api/product/bulk-delete'
        ? json(200, {
            results: [{ id: 'prd_1', status: 'ok', error: null }],
            ok: 1,
            failed: 0,
            bulk_operation: null,
          })
        : undefined,
    );
    await screen.findByText('Classic Tee 1');
    await user.click(screen.getByRole('checkbox', { name: 'Select Classic Tee 1' }));
    await user.click(screen.getByRole('button', { name: 'Delete' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('They can be restored for 30 days.')).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Move to Trash' }));
    expect(await within(dialog).findByText('1 updated, 0 failed')).toBeInTheDocument();
    expect(view.sent.find((s) => s.url.pathname === '/env/api/product/bulk-delete')?.body).toEqual({
      ids: ['prd_1'],
    });
  });

  it('hides write actions without the permissions', async () => {
    render(`${BASE}/products`, ['products:read']);
    await screen.findByText('Classic Tee 1');
    expect(screen.queryByRole('link', { name: 'Create product' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Trash' })).toBeNull();
  });
});

describe('product trash (F07.12)', () => {
  it('lists with include_deleted and restores', async () => {
    const user = userEvent.setup();
    const view = render(`${BASE}/products/trash`, ALL, ({ url }) => {
      if (url.pathname === '/env/api/product/prd_1/restore') return json(200, {});
      if (url.pathname === '/env/api/product')
        return json(
          200,
          page([
            listItem(1, {
              deleted_at: '2026-01-02T00:00:00.000Z',
              purge_after: new Date(Date.now() + 4.5 * 86_400_000).toISOString(),
            }),
          ]),
        );
      return undefined;
    });
    await screen.findByText('Classic Tee 1');
    expect(view.sent[0]?.url.searchParams.get('include_deleted')).toBe('true');
    expect(screen.getByText('5 days')).toBeInTheDocument();
    await user.click(screen.getByRole('checkbox', { name: 'Select Classic Tee 1' }));
    await user.click(screen.getByRole('button', { name: 'Restore' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Restore' }));
    await waitFor(() => {
      expect(view.sent.some((s) => s.url.pathname === '/env/api/product/prd_1/restore')).toBe(true);
    });
  });

  it('asks for the product name before deleting permanently', async () => {
    const user = userEvent.setup();
    const view = render(`${BASE}/products/trash`, ALL, ({ url, method }) => {
      if (method === 'DELETE') return json(200, { id: 'prd_1' });
      if (url.pathname === '/env/api/product')
        return json(
          200,
          page([
            listItem(1, {
              deleted_at: '2026-01-02T00:00:00.000Z',
              purge_after: '2026-02-01T00:00:00.000Z',
            }),
          ]),
        );
      return undefined;
    });
    await screen.findByText('Classic Tee 1');
    await user.click(screen.getByRole('checkbox', { name: 'Select Classic Tee 1' }));
    await user.click(screen.getByRole('button', { name: 'Delete permanently' }));
    const dialog = await screen.findByRole('dialog');
    const confirm = within(dialog).getByRole('button', { name: 'Delete permanently' });
    expect(confirm).toBeDisabled();
    await user.type(within(dialog).getByLabelText('Confirmation'), 'Classic Tee 1');
    await user.click(confirm);
    await waitFor(() => {
      expect(
        view.sent.some(
          (s) => s.method === 'DELETE' && s.url.pathname === '/env/api/product/prd_1/purge',
        ),
      ).toBe(true);
    });
  });
});
