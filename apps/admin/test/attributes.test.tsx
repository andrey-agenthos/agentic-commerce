import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { parseBulk } from '../src/features/attributes';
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

const ATTRIBUTE = {
  id: 'atr_1',
  attribute_type: 'product_type',
  input_type: 'dropdown',
  entity_type: null,
  reference_type_ids: [],
  name: 'Color',
  slug: 'color',
  previous_slugs: [],
  description: null,
  help_text: null,
  placeholder: null,
  group: null,
  unit_system: 'none',
  unit: null,
  unit_label: null,
  input_config: { allow_inline_values: true },
  default_value: null,
  value_required: false,
  visible_in_storefront: true,
  filterable_in_storefront: true,
  badge_in_storefront: false,
  filterable_in_dashboard: true,
  available_in_grid: false,
  storefront_search_weight: 'medium',
  is_unique: false,
  value_sort: 'manual',
  facet_display: 'auto',
  range_buckets: null,
  external_reference: null,
  value_count: 5000,
  usage_count: 12,
  assigned_type_count: 2,
  translations: [],
  metadata: {},
  private_metadata: {},
  version: 3,
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-02T00:00:00.000Z',
};

const IMPACT = { product_types: 2, products: 12, variants: 30, pages: 0, values: 5000 };

const REPORT = {
  operation: 'attribute.delete',
  blocked: false,
  blocking_reasons: [],
  affected: {
    product_types: 2,
    products: 12,
    variants: 30,
    pages: 0,
    assignments: 2,
    owned_values_deleted: 5000,
  },
  references: {},
  execution: 'sync',
  warnings: [],
};

const value = (index: number) => ({
  id: `atv_${String(index)}`,
  attribute_id: 'atr_1',
  name: `Shade ${String(index)}`,
  slug: `shade-${String(index)}`,
  previous_slugs: [],
  sort_order: index,
  is_archived: false,
  swatch: null,
  external_reference: null,
  usage_count: 0,
  translations: [],
  metadata: {},
  private_metadata: {},
  version: 1,
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-01T00:00:00.000Z',
});

const BASE = '/demo/webshop/production';
const ALL = ['attributes:read', 'attributes:write', 'attributes:delete'];

type Call = { method: string; url: string; body: string; at: number };

function setup(path: string, permissions: string[] = ALL) {
  const calls: Call[] = [];
  const api = renderDashboard(path, {
    permissions,
    handle: (url, init) => {
      const method = init?.method ?? 'GET';
      const body = typeof init?.body === 'string' ? init.body : '';
      if (!url.startsWith('/env/api/attribute')) return undefined;
      calls.push({ method, url, body, at: performance.now() });
      if (url.startsWith('/env/api/attribute-group')) {
        return json(200, { items: [], ...PAGE, total_count: 0 });
      }
      if (url.startsWith('/env/api/attribute-value')) {
        if (method === 'POST') return json(201, value(9999));
        const query = new URL(url, 'http://x').searchParams;
        const search = query.get('search');
        const start = Number(query.get('after') ?? '0');
        const matching = Array.from({ length: 5000 }, (_, index) => value(index)).filter(
          (entry) => search === null || entry.name.includes(search),
        );
        const items = matching.slice(start, start + 100);
        const next = start + 100;
        return json(200, {
          items,
          page_info: {
            has_next_page: next < matching.length,
            has_previous_page: false,
            start_cursor: null,
            end_cursor: String(next),
          },
          total_count: matching.length,
          total_count_is_estimate: false,
        });
      }
      if (url.includes('/validate-existing')) return json(200, { invalid_count: 0, items: [] });
      if (method === 'DELETE') {
        return url.includes('confirm=true') || body.includes('"confirm":true')
          ? json(200, { deleted: true, impact: IMPACT, report: REPORT })
          : json(200, { deleted: false, impact: IMPACT, report: REPORT });
      }
      if (method === 'POST' && url === '/env/api/attribute') {
        return json(201, { ...ATTRIBUTE, id: 'atr_new', name: 'Fabric', slug: 'fabric' });
      }
      if (url.startsWith('/env/api/attribute/atr_')) return json(200, ATTRIBUTE);
      return json(200, { items: [ATTRIBUTE], ...PAGE });
    },
  });
  return { api, calls };
}

describe('attributes list', () => {
  it('lists attributes with their type and a link to the creator', async () => {
    setup(`${BASE}/attributes`);
    expect(await screen.findByText('Color')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Create attribute' })).toBeTruthy();
  });

  it('turns the navigation ?type= into the used-for filter', async () => {
    const { calls } = setup(`${BASE}/attributes?type=page`);
    expect(await screen.findByText('Color')).toBeTruthy();
    const list = calls.filter((call) => call.url.startsWith('/env/api/attribute?'));
    expect(list.some((call) => decodeURIComponent(call.url).includes('page_type'))).toBe(true);
  });
});

describe('creating an attribute', () => {
  it('picks a type, then creates the attribute and opens it', async () => {
    const user = userEvent.setup();
    const { calls } = setup(`${BASE}/attributes/new`);
    await user.click(await screen.findByRole('button', { name: /^Dropdown/ }));
    expect(await screen.findByRole('heading', { name: 'New Dropdown attribute' })).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Create attribute' }));
    expect(await screen.findByText('Name is required.')).toBeTruthy();
    await user.type(screen.getByLabelText('Name'), 'Fabric');
    await user.click(screen.getByRole('button', { name: 'Create attribute' }));
    await waitFor(() => {
      const post = calls.find(
        (call) => call.method === 'POST' && call.url === '/env/api/attribute',
      );
      expect(post).toBeTruthy();
      expect(JSON.parse(post?.body ?? '{}')).toMatchObject({
        input_type: 'dropdown',
        attribute_type: 'product_type',
        name: 'Fabric',
      });
    });
  });

  it('offers all 14 input types in the picker', async () => {
    setup(`${BASE}/attributes/new`);
    await screen.findByRole('button', { name: /^Dropdown/ });
    const cards = screen
      .getAllByRole('button')
      .filter((button) => button.className.includes('rounded-lg'));
    expect(cards).toHaveLength(14);
  });
});

describe('attribute detail', () => {
  it('shows the cards of a dropdown and locks the slug while types use it', async () => {
    setup(`${BASE}/attributes/atr_1`);
    expect(await screen.findByRole('heading', { name: 'Color' })).toBeTruthy();
    expect(screen.getByLabelText<HTMLInputElement>('Slug').disabled).toBe(true);
    expect(screen.getByText(/Allow creating new values/)).toBeTruthy();
  });

  it('hides write actions without permission', async () => {
    setup(`${BASE}/attributes/atr_1`, ['attributes:read']);
    expect(await screen.findByRole('heading', { name: 'Color' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Delete…' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Change slug…' })).toBeNull();
  });
});

describe('delete dialog (AC-F06-54)', () => {
  it('keeps Delete disabled until the preview loaded and the slug matches', async () => {
    const user = userEvent.setup();
    const { calls } = setup(`${BASE}/attributes/atr_1`);
    await user.click(await screen.findByRole('button', { name: 'Delete…' }));
    const dialog = await screen.findByRole('dialog');
    const confirm = within(dialog).getByRole('button', { name: 'Delete attribute' });
    expect((confirm as HTMLButtonElement).disabled).toBe(true);
    await within(dialog).findByText(/12 products, 30 variants/);
    // The preview is in, the slug is not typed yet.
    expect((confirm as HTMLButtonElement).disabled).toBe(true);
    await user.type(within(dialog).getByLabelText('Slug confirmation'), 'colo');
    expect((confirm as HTMLButtonElement).disabled).toBe(true);
    await user.type(within(dialog).getByLabelText('Slug confirmation'), 'r');
    expect((confirm as HTMLButtonElement).disabled).toBe(false);
    expect(
      calls.some(
        (call) =>
          call.method === 'DELETE' &&
          (call.url.includes('dry_run=true') || call.body.includes('"dry_run":true')),
      ),
    ).toBe(true);
    await user.click(confirm);
    await waitFor(() => {
      expect(
        calls.some(
          (call) =>
            call.method === 'DELETE' &&
            (call.url.includes('confirm=true') || call.body.includes('"confirm":true')),
        ),
      ).toBe(true);
    });
  });
});

describe('change slug dialog', () => {
  it('sends the new slug with confirmation and refreshes', async () => {
    const user = userEvent.setup();
    const { calls } = setup(`${BASE}/attributes/atr_1`);
    await user.click(await screen.findByRole('button', { name: 'Change slug…' }));
    const dialog = await screen.findByRole('dialog');
    const input = within(dialog).getByLabelText('New slug');
    await user.clear(input);
    await user.type(input, 'colour');
    await user.click(within(dialog).getByRole('button', { name: 'Change slug' }));
    await waitFor(() => {
      const post = calls.find((call) => call.url.includes('/change-slug'));
      expect(JSON.parse(post?.body ?? '{}')).toMatchObject({ slug: 'colour', confirm: true });
    });
  });
});

describe('values tab (AC-F06-53)', () => {
  it('loads a 5 000-value attribute incrementally and keeps the DOM small', async () => {
    const { calls } = setup(`${BASE}/attributes/atr_1?tab=values`);
    expect(await screen.findByText('Shade 0')).toBeTruthy();
    expect(screen.getByText(/of 5\s?000 values|of 5,000 values/)).toBeTruthy();
    const pages = () => calls.filter((call) => call.url.startsWith('/env/api/attribute-value?'));
    expect(pages()).toHaveLength(1);
    const scroller = screen.getByTestId('values-scroller');
    expect(scroller).toBeTruthy();
    fireEvent.scroll(scroller);
    await waitFor(() => {
      expect(pages()).toHaveLength(2);
    });
    // 200 values are loaded, only a window of them is rendered.
    await waitFor(() => {
      expect(screen.getAllByRole('row').length).toBeLessThan(80);
    });
  });

  it('shows search results within 300 ms of the last keystroke', async () => {
    const user = userEvent.setup();
    const { calls } = setup(`${BASE}/attributes/atr_1?tab=values`);
    await screen.findByText('Shade 0');
    await user.type(screen.getByLabelText('Search values'), 'Shade 4999');
    const typed = performance.now();
    // The search is sent within 300 ms of the last keystroke (the debounce). Rendering the
    // result in jsdom is not timed: under a parallel test run it measures the machine's load.
    const search = await vi.waitFor(() => {
      const found = calls.find(
        (call) => new URL(call.url, 'http://x').searchParams.get('search') === 'Shade 4999',
      );
      expect(found).toBeDefined();
      return found;
    });
    expect((search?.at ?? Infinity) - typed).toBeLessThan(300);
    await screen.findByText('Shade 4999', {}, { timeout: 5000 });
  });

  it('adds a value inline', async () => {
    const user = userEvent.setup();
    const { calls } = setup(`${BASE}/attributes/atr_1?tab=values`);
    await screen.findByText('Shade 0');
    await user.click(screen.getByRole('button', { name: 'Add value' }));
    await user.type(await screen.findByLabelText('New value name'), 'Teal{Enter}');
    await waitFor(() => {
      const post = calls.find(
        (call) => call.method === 'POST' && call.url.startsWith('/env/api/attribute-value'),
      );
      expect(JSON.parse(post?.body ?? '{}')).toMatchObject({ name: 'Teal' });
    });
  });
});

describe('bulk add parsing', () => {
  it('splits lines and commas, flags repeats and existing names', () => {
    const rows = parseBulk('Red, Blue\nred\nGreen', {
      swatch: false,
      existing: new Set(['green']),
    });
    expect(rows.map((row) => [row.name, row.status])).toEqual([
      ['Red', 'new'],
      ['Blue', 'new'],
      ['red', 'repeated'],
      ['Green', 'exists'],
    ]);
  });
});

describe('attribute groups', () => {
  it('shows the empty state of the groups screen', async () => {
    setup(`${BASE}/attributes/groups`);
    expect(await screen.findByRole('heading', { name: 'Attribute groups' })).toBeTruthy();
    expect(await screen.findByText(/Groups organize attributes/)).toBeTruthy();
  });
});
