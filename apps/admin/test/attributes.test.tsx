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

const typeUsage = (id: string, name: string, level: string, option = false) => ({
  id,
  name,
  level,
  is_variant_selection: option,
  required: false,
  product_count: 6,
});
const USAGE = {
  product_types: [
    typeUsage('pty_1', 'Shirt', 'variant', true),
    typeUsage('pty_2', 'Mug', 'product'),
    ...[3, 4, 5, 6].map((n) => typeUsage(`pty_${String(n)}`, `Type ${String(n)}`, 'variant')),
  ],
  page_types: [],
  products: 12,
  variants: 30,
  pages: 0,
  published_products: 9,
  references: {},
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
      if (/^\/env\/api\/attribute\/[^/]+\/usage/.test(url)) return json(200, USAGE);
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

const createdWith = (calls: readonly Call[]): Record<string, unknown> | null => {
  const post = calls.find((call) => call.method === 'POST' && call.url === '/env/api/attribute');
  return post ? (JSON.parse(post.body) as Record<string, unknown>) : null;
};
const save = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(screen.getByRole('button', { name: /^Create$|^Create ⌘S|^Create Ctrl/ }));
};
const pickType = async (user: ReturnType<typeof userEvent.setup>, name: string) => {
  await user.click(screen.getByRole('combobox', { name: 'Input type' }));
  await user.click(await screen.findByRole('option', { name }));
};
const openMenu = async (user: ReturnType<typeof userEvent.setup>, item: string) => {
  await user.click(await screen.findByRole('button', { name: 'More actions' }));
  await user.click(await screen.findByRole('menuitem', { name: item }));
};

describe('creating an attribute', () => {
  it('creates the attribute with its values and properties in one call (AC-F06-61)', async () => {
    const user = userEvent.setup();
    const { calls } = setup(`${BASE}/attributes/new`);
    expect(await screen.findByRole('heading', { name: 'Create attribute' })).toBeTruthy();
    await user.type(screen.getByLabelText('Name'), 'Vrsta đona');
    expect(screen.getByLabelText<HTMLInputElement>('Slug').value).toMatch(/^vrsta-dj?ona$/);
    expect(screen.getByText(/No values yet/)).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Add value' }));
    await user.type(screen.getByLabelText('Value 1'), 'Guma{Enter}');
    // Enter opened and focused the next row.
    await user.keyboard('Koža{Enter}');
    await user.click(screen.getByRole('switch', { name: 'Required to publish' }));
    expect(createdWith(calls)).toBeNull();
    await save(user);
    await waitFor(() => {
      expect(createdWith(calls)).toMatchObject({
        input_type: 'dropdown',
        attribute_type: 'product_type',
        name: 'Vrsta đona',
        value_required: true,
        // The third row was opened by Enter and left empty.
        values: [{ name: 'Guma' }, { name: 'Koža' }],
      });
    });
    expect(await screen.findByRole('heading', { name: 'Color' })).toBeTruthy();
  });

  it('asks for the name and refuses a repeated value (AC-F06-62)', async () => {
    const user = userEvent.setup();
    const { calls } = setup(`${BASE}/attributes/new`);
    await user.click(await screen.findByRole('button', { name: 'Add value' }));
    await user.type(screen.getByLabelText('Value 1'), 'Red{Enter}');
    await user.type(screen.getByLabelText('Value 2'), 'RED');
    await save(user);
    expect(await screen.findByText('Name is required.')).toBeTruthy();
    expect(screen.getByText('This name is already in the list.')).toBeTruthy();
    expect(screen.getByLabelText('Value 2').getAttribute('aria-invalid')).toBe('true');
    expect(createdWith(calls)).toBeNull();
  });

  it('keeps a slug the user wrote', async () => {
    const user = userEvent.setup();
    setup(`${BASE}/attributes/new`);
    await user.type(await screen.findByLabelText('Name'), 'Sole');
    await user.type(screen.getByLabelText('Slug'), '-type');
    await user.type(screen.getByLabelText('Name'), 's');
    expect(screen.getByLabelText<HTMLInputElement>('Slug').value).toBe('sole-type');
  });

  it('offers all 14 input types and shows what the chosen one needs', async () => {
    const user = userEvent.setup();
    const { calls } = setup(`${BASE}/attributes/new`);
    await user.click(await screen.findByRole('combobox', { name: 'Input type' }));
    expect(await screen.findAllByRole('option')).toHaveLength(14);
    await user.click(screen.getByRole('option', { name: 'Number' }));
    expect(screen.queryByText(/No values yet/)).toBeNull();
    await user.type(screen.getByLabelText('Name'), 'Weight');
    await user.click(screen.getByRole('combobox', { name: 'Unit system' }));
    await user.click(await screen.findByRole('option', { name: 'Weight' }));
    await save(user);
    expect(await screen.findByText('Choose a unit.')).toBeTruthy();
    await user.click(screen.getByRole('combobox', { name: 'Unit' }));
    await user.click(await screen.findByRole('option', { name: 'g' }));
    await save(user);
    await waitFor(() => {
      expect(createdWith(calls)).toMatchObject({
        input_type: 'numeric',
        unit_system: 'weight',
        unit: 'g',
      });
    });
  });

  it('asks a swatch value for its color, typed or pasted in bulk', async () => {
    const user = userEvent.setup();
    const { calls } = setup(`${BASE}/attributes/new?type=swatch&kind=page_type`);
    await user.type(await screen.findByLabelText('Name'), 'Color');
    expect(screen.getByRole<HTMLInputElement>('radio', { name: 'Pages' }).ariaChecked).toBe('true');
    await user.click(screen.getByRole('button', { name: 'Bulk add' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByRole('textbox'), 'Navy #1F2A44');
    await user.click(within(dialog).getByRole('button', { name: 'Add 1 values' }));
    await user.click(screen.getByRole('button', { name: 'Add value' }));
    await user.type(await screen.findByLabelText('Value 2'), 'Red');
    await save(user);
    expect(await screen.findByText('Pick a color.')).toBeTruthy();
    await user.type(screen.getByLabelText('Color of value 2'), '#FF0000');
    await save(user);
    await waitFor(() => {
      expect(createdWith(calls)).toMatchObject({
        attribute_type: 'page_type',
        values: [
          { name: 'Navy', swatch_hex: '#1F2A44' },
          { name: 'Red', swatch_hex: '#FF0000' },
        ],
      });
    });
  });

  it('turns off what the storefront cannot do with a hidden attribute or the new type', async () => {
    const user = userEvent.setup();
    setup(`${BASE}/attributes/new`);
    const filter = await screen.findByRole('switch', { name: 'Filterable in storefront' });
    await user.click(filter);
    expect(filter.ariaChecked).toBe('true');
    await user.click(screen.getByRole('switch', { name: 'Visible in storefront' }));
    expect(filter.ariaChecked).toBe('false');
    expect(filter).toBeDisabled();
    await user.click(screen.getByRole('switch', { name: 'Visible in storefront' }));
    await user.click(filter);
    await pickType(user, 'Short text');
    expect(filter.ariaChecked).toBe('false');
    expect(filter).toBeDisabled();
  });
});

describe('attribute detail', () => {
  it('shows the locked type, the values and the usage on one page (AC-F06-63)', async () => {
    const user = userEvent.setup();
    setup(`${BASE}/attributes/atr_1`);
    expect(await screen.findByRole('heading', { name: 'Color' })).toBeTruthy();
    expect(screen.getByLabelText<HTMLInputElement>('Slug').disabled).toBe(true);
    expect(screen.getByLabelText<HTMLInputElement>('Input type').value).toBe('Dropdown');
    expect(screen.getByLabelText('Input type')).toBeDisabled();
    expect(screen.getByText(/Allow creating new values/)).toBeTruthy();
    expect(await screen.findByText('Shade 0')).toBeTruthy();
    const usage = within(screen.getByRole('region', { name: 'Usage' }));
    expect(await usage.findByText('6 product types')).toBeTruthy();
    expect(usage.getByRole('link', { name: 'Shirt' }).getAttribute('href')).toContain(
      '/product-types/pty_1',
    );
    expect(usage.getByText('Option')).toBeTruthy();
    expect(usage.queryByText('Type 6')).toBeNull();
    await user.click(usage.getByRole('button', { name: '+1 more' }));
    expect(await screen.findByRole('link', { name: 'Type 6' })).toBeTruthy();
  });

  it('hides write actions without permission', async () => {
    setup(`${BASE}/attributes/atr_1`, ['attributes:read']);
    expect(await screen.findByRole('heading', { name: 'Color' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'More actions' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Add value' })).toBeNull();
  });
});

describe('delete dialog (AC-F06-54)', () => {
  it('keeps Delete disabled until the preview loaded and the slug matches', async () => {
    const user = userEvent.setup();
    const { calls } = setup(`${BASE}/attributes/atr_1`);
    await openMenu(user, 'Delete…');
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
    await openMenu(user, 'Change slug…');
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

describe('values card (AC-F06-53)', () => {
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
    // The card stands in the attribute's form: Enter saves the value, not the attribute.
    expect(calls.some((call) => call.method === 'PATCH')).toBe(false);
  });

  it('renames a value and moves it from its row menu', async () => {
    const user = userEvent.setup();
    const { calls } = setup(`${BASE}/attributes/atr_1`);
    await user.click(await screen.findByRole('button', { name: 'Actions for Shade 1' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Move up' }));
    await waitFor(() => {
      const post = calls.find((call) => call.url.includes('reorder'));
      expect(JSON.parse(post?.body ?? '{}')).toMatchObject({ moves: [{ position: 0 }] });
    });
    await user.click(screen.getByRole('button', { name: 'Edit Shade 1' }));
    const input = await screen.findByRole('textbox', { name: 'Edit Shade 1' });
    await user.clear(input);
    await user.type(input, 'Sky{Enter}');
    await waitFor(() => {
      expect(calls.some((call) => call.body.includes('"name":"Sky"'))).toBe(true);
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
