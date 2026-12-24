import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { renderDashboard } from './dashboard-fixture';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

const page = (items: unknown[]) => ({
  items,
  page_info: {
    has_next_page: false,
    has_previous_page: false,
    start_cursor: null,
    end_cursor: null,
  },
  total_count: items.length,
  total_count_is_estimate: false,
});

const attribute = (id: string, slug: string, name: string, input_type: string, extra = {}) => ({
  id,
  attribute_type: 'product_type',
  input_type,
  entity_type: null,
  reference_type_ids: [],
  name,
  slug,
  previous_slugs: [],
  description: null,
  help_text: null,
  placeholder: null,
  group: null,
  unit_system: 'none',
  unit: null,
  unit_label: null,
  input_config: {},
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
  value_count: 3,
  usage_count: 0,
  assigned_type_count: 1,
  translations: [],
  metadata: {},
  private_metadata: {},
  version: 1,
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-01T00:00:00.000Z',
  ...extra,
});

const MATERIAL = attribute('atr_mat', 'material', 'Material', 'multiselect');
const COLOR = attribute('atr_col', 'color', 'Color', 'swatch');
const FIT = attribute('atr_fit', 'fit', 'Fit', 'dropdown');
const SIZE = attribute('atr_size', 'size', 'Size', 'dropdown', { assigned_type_count: 0 });
const LINE = attribute('atr_line', 'brand-line', 'Brand line', 'plain_text');
const ATTRIBUTES = [MATERIAL, LINE, COLOR, FIT, SIZE];

const summary = (entry: { id: string; slug: string; name: string; input_type: string }) => ({
  id: entry.id,
  slug: entry.slug,
  name: entry.name,
  input_type: entry.input_type,
});

const TYPE = {
  id: 'pty_tshirt',
  name: 'T-shirt',
  slug: 't-shirt',
  description: null,
  kind: 'standard',
  has_variants: true,
  is_shipping_required: true,
  tax_class: null,
  default_weight_grams: '180',
  default_length_mm: null,
  default_width_mm: null,
  default_height_mm: null,
  track_inventory_default: null,
  variant_name_template: '{color}',
  sku_template: null,
  product_attributes: [
    {
      attribute: summary(MATERIAL),
      sort_order: 0,
      group: null,
      value_required_override: null,
      is_key_spec: false,
      effective_required: false,
    },
    {
      attribute: summary(LINE),
      sort_order: 1,
      group: null,
      value_required_override: null,
      is_key_spec: false,
      effective_required: false,
    },
  ],
  variant_attributes: [
    {
      attribute: summary(COLOR),
      sort_order: 0,
      group: null,
      value_required_override: null,
      is_key_spec: false,
      effective_required: true,
      is_variant_selection: true,
      selection_display: 'auto',
    },
    {
      attribute: summary(FIT),
      sort_order: 1,
      group: null,
      value_required_override: null,
      is_key_spec: false,
      effective_required: false,
      is_variant_selection: false,
      selection_display: 'auto',
    },
  ],
  variant_selection_count: 1,
  product_count: 3,
  external_reference: null,
  warnings: [],
  metadata: {},
  private_metadata: {},
  version: 4,
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-02T00:00:00.000Z',
};

const report = (blocked = false) => ({
  operation: 'product_type.unassign_attributes',
  blocked,
  blocking_reasons: blocked ? [{ code: 'SELECTION_COLLISION' }] : [],
  affected: {
    product_types: 1,
    products: 3,
    variants: 9,
    pages: 0,
    assignments: 1,
    owned_values_deleted: 3,
  },
  references: {},
  execution: 'sync',
  warnings: [],
});

const value = (id: string, name: string) => ({
  id,
  attribute_id: 'atr_size',
  name,
  slug: name.toLowerCase(),
  previous_slugs: [],
  sort_order: 0,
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
const ALL = [
  'product_types:read',
  'product_types:write',
  'product_types:delete',
  'attributes:read',
  'products:read',
];

type Call = { method: string; url: string; body: string };

function setup(
  path: string,
  options: { existing?: readonly unknown[]; blockedOff?: boolean; permissions?: string[] } = {},
) {
  const calls: Call[] = [];
  const existing = options.existing ?? ATTRIBUTES;
  const view = renderDashboard(path, {
    permissions: options.permissions ?? ALL,
    handle: (url, init) => {
      const method = init?.method ?? 'GET';
      const body = typeof init?.body === 'string' ? init.body : '';
      const record = () => calls.push({ method, url, body });
      if (url.startsWith('/env/api/user-preference')) {
        return json(200, { values: {}, defaults: [] });
      }
      if (url.startsWith('/env/api/attribute-group')) return json(200, page([]));
      if (url.startsWith('/env/api/attribute-value')) {
        return json(200, page([value('atv_s', 'S'), value('atv_m', 'M')]));
      }
      if (url.startsWith('/env/api/attribute/')) {
        if (url.includes('/usage')) return undefined;
        if (method === 'GET') return json(200, MATERIAL);
        record();
        return json(200, { ...MATERIAL, name: 'Fabric', version: 2 });
      }
      if (url.startsWith('/env/api/attribute')) {
        if (method === 'POST') {
          record();
          const input = JSON.parse(body) as { slug: string; name: string; input_type: string };
          return json(
            201,
            attribute(`atr_${input.slug}`, input.slug, input.name, input.input_type),
          );
        }
        return json(200, page([...existing]));
      }
      if (url.startsWith('/env/api/product?') || url.startsWith('/env/api/product/')) {
        return json(200, page([]));
      }
      if (!url.startsWith('/env/api/product-type')) return undefined;
      if (method === 'GET' && !url.startsWith('/env/api/product-type/')) {
        return json(200, page([TYPE]));
      }
      if (method === 'GET') return json(200, TYPE);
      record();
      if (url.includes('/update-attribute-assignment') && body.includes('"dry_run":true')) {
        return json(200, report(options.blockedOff === true));
      }
      if (body.includes('"dry_run":true')) return json(200, report());
      if (method === 'POST' && url === '/env/api/product-type') {
        return json(201, { ...TYPE, id: 'pty_new' });
      }
      return json(200, { ...TYPE, version: TYPE.version + 1 });
    },
  });
  return { ...view, calls };
}

const lastCall = (calls: Call[], fragment: string, method = 'POST') =>
  calls.filter((call) => call.method === method && call.url.includes(fragment)).at(-1);

describe('product types list (F06.12, §12.5)', () => {
  it('lists the types with their options and product count', async () => {
    setup(`${BASE}/product-types`);
    expect(await screen.findByText('T-shirt')).toBeInTheDocument();
    expect(screen.getByText('Color')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '3' })).toHaveAttribute(
      'href',
      expect.stringContaining('/products?filter='),
    );
  });
});

describe('create a product type (§12.5)', () => {
  it('creates a blank type and opens it', async () => {
    const user = userEvent.setup();
    const { calls, router } = setup(`${BASE}/product-types/new`);
    await user.type(await screen.findByLabelText('Name'), 'Mugs');
    await user.click(screen.getByRole('radio', { name: /Digital/ }));
    await user.click(screen.getByRole('button', { name: 'Create product type' }));
    await waitFor(() => {
      expect(router.state.location.pathname).toBe(`${BASE}/product-types/pty_new`);
    });
    expect(JSON.parse(lastCall(calls, '/product-type')?.body ?? '{}')).toEqual({
      name: 'Mugs',
      kind: 'digital',
      has_variants: true,
    });
  });

  it('previews a template: attributes to create and to reuse, then creates them', async () => {
    const user = userEvent.setup();
    const { calls } = setup(`${BASE}/product-types/new?template=apparel`, { existing: [COLOR] });
    const create = await screen.findByTestId('template-create');
    expect(within(create).getByText('Size')).toBeInTheDocument();
    expect(within(create).getByText('Material')).toBeInTheDocument();
    expect(within(create).getByText('Care instructions')).toBeInTheDocument();
    expect(within(screen.getByTestId('template-reuse')).getByText('Color')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Create product type' }));
    await waitFor(() => {
      expect(lastCall(calls, '/env/api/product-type')).toBeDefined();
    });
    const created = calls.filter((call) => call.url === '/env/api/attribute');
    expect(created.map((call) => (JSON.parse(call.body) as { slug: string }).slug)).toEqual([
      'size',
      'material',
      'care-instructions',
    ]);
    const type = JSON.parse(lastCall(calls, '/env/api/product-type')?.body ?? '{}') as {
      variant_attributes: unknown[];
      product_attributes: unknown[];
    };
    expect(type.variant_attributes).toEqual([
      { attribute: 'slug:color', is_variant_selection: true },
      { attribute: 'slug:size', is_variant_selection: true },
    ]);
    expect(type.product_attributes).toEqual([
      { attribute: 'slug:material' },
      { attribute: 'slug:care-instructions' },
    ]);
  });
});

describe('product type editor (F06.12, §12.6–12.8)', () => {
  const open = () => setup(`${BASE}/product-types/pty_tshirt`);

  it('saves the General card with expected_version', async () => {
    const user = userEvent.setup();
    const { calls } = open();
    const name = await screen.findByRole('textbox', { name: 'Name' });
    await user.clear(name);
    await user.type(name, 'Tees');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(lastCall(calls, '/product-type/pty_tshirt', 'PATCH')).toBeDefined();
    });
    const body: unknown = JSON.parse(
      lastCall(calls, '/product-type/pty_tshirt', 'PATCH')?.body ?? '{}',
    );
    expect(body).toMatchObject({ name: 'Tees', expected_version: 4, default_weight_grams: 180 });
  });

  it('shows options first, then the other variant attributes', async () => {
    open();
    const color = await screen.findByTestId('assignment-color');
    const fit = screen.getByTestId('assignment-fit');
    expect(color.compareDocumentPosition(fit) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByText('Other variant attributes')).toBeInTheDocument();
    expect(screen.getByText('Options: 1 / 5')).toBeInTheDocument();
  });

  it('assigns a new option with a default value for existing variants', async () => {
    const user = userEvent.setup();
    const { calls } = open();
    await screen.findByTestId('assignment-color');
    const assign = screen.getAllByRole('button', { name: 'Assign attributes' });
    await user.click(assign[1]!);
    const dialog = await screen.findByRole('dialog');
    await user.click(await within(dialog).findByRole('checkbox', { name: /Size/ }));
    await user.click(within(dialog).getByRole('checkbox', { name: 'Use as option' }));
    await user.click(within(dialog).getByRole('button', { name: 'Next' }));
    await user.click(await screen.findByRole('combobox', { name: 'Size' }));
    await user.click(await screen.findByRole('option', { name: 'M' }));
    await user.click(screen.getByRole('button', { name: 'Assign' }));
    await waitFor(() => {
      expect(lastCall(calls, '/assign-attributes')).toBeDefined();
    });
    expect(JSON.parse(lastCall(calls, '/assign-attributes')?.body ?? '{}')).toEqual({
      level: 'variant',
      items: [{ attribute: 'atr_size', is_variant_selection: true }],
      default_value_for_existing: { atr_size: { value: 'atv_m' } },
    });
    expect(await screen.findByText('1 attribute assigned.')).toBeInTheDocument();
  });

  it('removes an attribute after the impact and the consent checkbox', async () => {
    const user = userEvent.setup();
    const { calls } = open();
    await user.click(await screen.findByRole('button', { name: 'Actions for Material' }));
    await user.click(await screen.findByRole('button', { name: 'Remove…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Remove Material?' });
    expect(
      await within(dialog).findByText(/3 products will lose their Material values/),
    ).toBeInTheDocument();
    const remove = within(dialog).getByRole('button', { name: 'Remove' });
    expect(remove).toBeDisabled();
    await user.click(
      within(dialog).getByRole('checkbox', { name: 'I understand values will be deleted' }),
    );
    await user.click(remove);
    await waitFor(() => {
      expect(lastCall(calls, '/unassign-attributes')?.body).toContain('"confirm":true');
    });
    expect(JSON.parse(lastCall(calls, '/unassign-attributes')?.body ?? '{}')).toEqual({
      attribute_ids: ['atr_mat'],
      confirm: true,
    });
  });

  it('turns an attribute into an option with a default value', async () => {
    const user = userEvent.setup();
    const { calls } = open();
    await screen.findByTestId('assignment-fit');
    await user.click(screen.getByRole('switch', { name: 'Variant option: Fit' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add Fit as an option' });
    await user.click(within(dialog).getByRole('combobox', { name: 'Fit' }));
    await user.click(await screen.findByRole('option', { name: 'S' }));
    await user.click(within(dialog).getByRole('button', { name: 'Add option' }));
    await waitFor(() => {
      expect(lastCall(calls, '/update-attribute-assignment')).toBeDefined();
    });
    expect(JSON.parse(lastCall(calls, '/update-attribute-assignment')?.body ?? '{}')).toEqual({
      attribute: 'atr_fit',
      is_variant_selection: true,
      default_value_for_existing: { atr_fit: { value: 'atv_s' } },
    });
  });

  it('refuses to turn off an option that tells variants apart', async () => {
    const user = userEvent.setup();
    const { calls } = setup(`${BASE}/product-types/pty_tshirt`, { blockedOff: true });
    await screen.findByTestId('assignment-color');
    await user.click(screen.getByRole('switch', { name: 'Variant option: Color' }));
    expect(await screen.findByRole('dialog', { name: "Can't turn off Color" })).toBeInTheDocument();
    expect(
      calls
        .filter((call) => call.url.includes('/update-attribute-assignment'))
        .map((call) => call.body),
    ).toEqual([
      JSON.stringify({
        attribute: 'atr_col',
        is_variant_selection: false,
        dry_run: true,
      }),
    ]);
  });

  it('moves a variant attribute to product level with a strategy', async () => {
    const user = userEvent.setup();
    const { calls } = open();
    await user.click(await screen.findByRole('button', { name: 'Actions for Fit' }));
    await user.click(await screen.findByRole('button', { name: 'Move to product level…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Move Fit' });
    await user.click(
      await within(dialog).findByRole('radio', { name: "Use the default variant's value" }),
    );
    await user.click(within(dialog).getByRole('button', { name: 'Move' }));
    await waitFor(() => {
      expect(lastCall(calls, '/move-attribute-level')?.body).toContain('"confirm":true');
    });
    expect(JSON.parse(lastCall(calls, '/move-attribute-level')?.body ?? '{}')).toEqual({
      attribute: 'atr_fit',
      to: 'product',
      strategy: 'take_default_variant',
      confirm: true,
    });
  });

  it('reorders the product attributes and toasts "Order saved"', async () => {
    const user = userEvent.setup();
    const { calls } = open();
    await screen.findByTestId('assignment-brand-line');
    expect(screen.getByRole('button', { name: 'Move Brand line down' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Move Fit up' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Move Brand line up' }));
    expect(await screen.findByText('Order saved')).toBeInTheDocument();
    expect(JSON.parse(lastCall(calls, '/reorder-attributes')?.body ?? '{}')).toEqual({
      level: 'product',
      ordered_attribute_ids: ['atr_line', 'atr_mat'],
    });
  });
});

describe('an attribute from the type page (F25 §12.8.2, AC-F06-72)', () => {
  const EDIT = [...ALL, 'attributes:write'];

  it('saves the attribute in a dialog and keeps the unsaved type', async () => {
    const user = userEvent.setup();
    const { calls, router } = setup(`${BASE}/product-types/pty_tshirt`, { permissions: EDIT });
    const typeName = await screen.findByLabelText<HTMLInputElement>('Name');
    await user.type(typeName, ' 2');
    await user.click(await screen.findByRole('button', { name: 'Open attribute Material' }));
    const dialog = await screen.findByRole('dialog', { name: 'Material' });
    const name = within(dialog).getByLabelText('Name');
    await user.clear(name);
    await user.type(name, 'Fabric');
    // ⌘S saves the form in use, not the type under it.
    await user.keyboard('{Meta>}s{/Meta}');
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    const writes = calls.filter((call) => call.method !== 'GET');
    expect(writes.map((call) => call.url)).toEqual(['/env/api/attribute/atr_mat']);
    expect(JSON.parse(writes[0]?.body ?? '{}')).toMatchObject({ name: 'Fabric' });
    expect(screen.getByLabelText<HTMLInputElement>('Name').value).toBe('T-shirt 2');
    expect(router.state.location.pathname).toBe(`${BASE}/product-types/pty_tshirt`);
  });

  it('saves with the footer button and asks before closing over edits', async () => {
    const user = userEvent.setup();
    const { calls } = setup(`${BASE}/product-types/pty_tshirt`, { permissions: EDIT });
    await user.click(await screen.findByRole('button', { name: 'Open attribute Material' }));
    const dialog = await screen.findByRole('dialog', { name: 'Material' });
    await user.type(within(dialog).getByLabelText('Name'), ' x');
    await user.click(within(dialog).getByRole('button', { name: 'Close' }));
    expect(within(dialog).getByRole('alert')).toHaveTextContent('Discard your changes?');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect(calls.filter((call) => call.method !== 'GET').map((call) => call.url)).toEqual([
      '/env/api/attribute/atr_mat',
    ]);
  });

  it('is read-only without attributes:write', async () => {
    const user = userEvent.setup();
    setup(`${BASE}/product-types/pty_tshirt`);
    await user.click(await screen.findByRole('button', { name: 'Open attribute Material' }));
    const dialog = await screen.findByRole('dialog', { name: 'Material' });
    expect(within(dialog).queryByRole('button', { name: 'Save' })).toBeNull();
  });
});
