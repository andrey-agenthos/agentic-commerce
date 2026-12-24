import type { AssignedAttribute, Attribute, Product } from '@commerce/contracts';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { threeWayMerge, MAP_ENTRIES } from '../src/shared/form';
import { renderDashboard } from './dashboard-fixture';
import { PRODUCT_TYPE, attributeValue, json, page, product, variant } from './products-fixture';

/** F06.15: attribute values in the product and variant editors (F06 §12.4.1). */

type Sent = { method: string; path: string; body: Record<string, unknown> };

const BASE = '/demo/webshop/production';
const ALL = [
  'products:read',
  'products:write',
  'products:read_cost',
  'product_types:read',
  'attributes:read',
];

function definition(id: string, name: string, extra: Partial<Attribute> = {}): Attribute {
  return {
    id,
    attribute_type: 'product_type',
    input_type: 'plain_text',
    entity_type: null,
    reference_type_ids: [],
    name,
    slug: name.toLowerCase(),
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
    filterable_in_storefront: false,
    badge_in_storefront: false,
    filterable_in_dashboard: false,
    available_in_grid: false,
    storefront_search_weight: 'none',
    is_unique: false,
    value_sort: 'manual',
    facet_display: 'auto',
    range_buckets: null,
    external_reference: null,
    value_count: 2,
    usage_count: 0,
    assigned_type_count: 1,
    translations: [],
    metadata: {},
    private_metadata: {},
    version: 1,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
    ...extra,
  };
}

const COLOR = definition('atr_color', 'Color', {
  input_type: 'dropdown',
  input_config: { allow_inline_values: false },
});
const FIT = definition('atr_fit', 'Fit');
const CARE = definition('atr_care', 'Care');
const ORIGIN = definition('atr_origin', 'Origin');

const assign = (attribute: Attribute, sort: number, extra: Record<string, unknown> = {}) => ({
  attribute: {
    id: attribute.id,
    slug: attribute.slug,
    name: attribute.name,
    input_type: attribute.input_type,
  },
  sort_order: sort,
  group: null,
  value_required_override: null,
  is_key_spec: false,
  effective_required: false,
  ...extra,
});

const OPTION = assign(COLOR, 1, {
  effective_required: true,
  is_variant_selection: true,
  selection_display: 'buttons',
});

const holds = (attribute: Attribute, value: Record<string, unknown>): AssignedAttribute => ({
  attribute: {
    id: attribute.id,
    slug: attribute.slug,
    name: attribute.name,
    input_type: attribute.input_type,
    unit: null,
    help_text: null,
    group: null,
    is_variant_selection: false,
    selection_display: null,
    required: false,
  },
  values: [{ id: 'atv_1', slug: null, name: 'x', is_archived: false, ...value }],
  display_value: 'x',
});

function render(
  path: string,
  type: Record<string, unknown>,
  handle: (sent: Sent) => Response | undefined,
  permissions: string[] = ALL,
) {
  const sent: Sent[] = [];
  renderDashboard(path, {
    permissions,
    handle: (url, init) => {
      const { pathname } = new URL(url, 'http://x');
      if (!pathname.startsWith('/env/api/') || pathname.startsWith('/env/api/dashboard'))
        return undefined;
      const entry: Sent = {
        method: init?.method ?? 'GET',
        path: pathname.replace('/env/api', ''),
        body:
          typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : {},
      };
      sent.push(entry);
      const own = handle(entry);
      if (own) return own;
      if (entry.path === '/product-type/pty_1') return json(200, { ...PRODUCT_TYPE, ...type });
      if (entry.path === '/attribute') return json(200, page([COLOR, FIT, CARE, ORIGIN]));
      if (entry.path === '/attribute-group') return json(200, page([]));
      if (entry.path === '/attribute-value')
        return json(
          200,
          page([attributeValue('val_red', 'Red'), attributeValue('val_blue', 'Blue')]),
        );
      return json(404, { errors: [{ code: 'NOT_FOUND', message: 'x', message_key: 'x' }] });
    },
  });
  return sent;
}

const created = (item: Sent) => item.method === 'POST' && item.path === '/product';

const TYPE = {
  has_variants: false,
  product_attributes: [assign(FIT, 1), assign(CARE, 2), assign(ORIGIN, 3)],
  variant_attributes: [],
};
const HELD: Partial<Product> = {
  attributes: [holds(FIT, { plain_text: 'Slim' }), holds(CARE, { plain_text: 'Wash cold' })],
};

describe('attributes in the product editor', () => {
  it('sends only the changed and the cleared attribute (AC-F06-64)', async () => {
    const user = userEvent.setup();
    const sent = render(`${BASE}/products/prd_1`, TYPE, (request) => {
      if (request.path !== '/product/prd_1') return undefined;
      return json(200, { ...product(HELD), warnings: [] });
    });
    const fit = await screen.findByLabelText<HTMLInputElement>('Fit');
    expect(fit.value).toBe('Slim');
    expect(screen.getByText('2 of 3 filled')).toBeTruthy();
    await user.clear(fit);
    await user.type(fit, 'Regular');
    await user.clear(screen.getByLabelText('Care'));
    expect(screen.getByText('1 of 3 filled')).toBeTruthy();
    await user.click(await screen.findByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(sent.some((item) => item.method === 'PATCH')).toBe(true);
    });
    expect(sent.find((item) => item.method === 'PATCH')?.body).toEqual({
      expected_version: 4,
      attributes: [
        { attribute: 'atr_fit', plain_text: 'Regular' },
        { attribute: 'atr_care', plain_text: null },
      ],
    });
  });

  it('is clean again after typing and deleting a value the product never had', async () => {
    const user = userEvent.setup();
    render(`${BASE}/products/prd_1`, TYPE, (request) =>
      request.path === '/product/prd_1' ? json(200, product(HELD)) : undefined,
    );
    const origin = await screen.findByLabelText('Origin');
    await user.type(origin, 'P');
    expect(await screen.findByRole('button', { name: 'Save' })).toBeTruthy();
    await user.clear(origin);
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
    });
  });

  it('shows a server error on the row of its attribute (AC-F06-66)', async () => {
    const user = userEvent.setup();
    render(`${BASE}/products/prd_1`, TYPE, (request) => {
      if (request.method === 'PATCH') {
        return json(422, {
          errors: [
            {
              code: 'ATTRIBUTE_VALUE_NOT_UNIQUE',
              message: 'Already used',
              message_key: 'x',
              field: 'attributes[0].plain_text',
            },
          ],
        });
      }
      return request.path === '/product/prd_1' ? json(200, product(HELD)) : undefined;
    });
    await user.type(await screen.findByLabelText('Care'), '!');
    await user.click(await screen.findByRole('button', { name: 'Save' }));
    const row = screen.getByTestId('attribute-row-care');
    expect(await within(row).findByText('Already used')).toBeTruthy();
  });

  it('needs the options of the first variant on create (AC-F06-65)', async () => {
    const user = userEvent.setup();
    const sent = render(
      `${BASE}/products/new?type=pty_1`,
      { ...TYPE, has_variants: true, variant_attributes: [OPTION] },
      (request) =>
        request.path === '/product' && request.method === 'POST'
          ? json(201, { ...product({ id: 'prd_9' }), warnings: [] })
          : undefined,
    );
    await user.type(await screen.findByLabelText('Name'), 'Hoodie');
    const options = await screen.findByRole('region', { name: 'Variant options' });
    await user.click(screen.getByRole('button', { name: 'Create' }));
    expect(await within(options).findByText('Choose a value for Color.')).toBeTruthy();
    expect(sent.some(created)).toBe(false);

    await user.click(within(options).getByRole('combobox'));
    await user.click(await screen.findByRole('option', { name: /Red/ }));
    await user.type(screen.getByLabelText('Fit'), 'Slim');
    await user.click(screen.getByRole('button', { name: 'Create' }));
    await waitFor(() => {
      expect(sent.some(created)).toBe(true);
    });
    const body = sent.find(created)?.body;
    expect(body).toMatchObject({
      product_type: 'pty_1',
      attributes: [{ attribute: 'atr_fit', plain_text: 'Slim' }],
      variants: [{ attributes: [{ attribute: 'atr_color', dropdown: { value: 'val_red' } }] }],
    });
  });

  it('shows the missing count when the attributes cannot be read', async () => {
    render(
      `${BASE}/products/prd_1`,
      TYPE,
      (request) =>
        request.path === '/product/prd_1'
          ? json(200, product({ ...HELD, missing_required_count: 2 }))
          : undefined,
      ['products:read', 'products:write'],
    );
    expect(await screen.findByText(/2 required attributes have no value/)).toBeTruthy();
    expect(screen.queryByLabelText('Fit')).toBeNull();
  });

  it('is read-only without products:write', async () => {
    render(
      `${BASE}/products/prd_1`,
      TYPE,
      (request) => (request.path === '/product/prd_1' ? json(200, product(HELD)) : undefined),
      ['products:read', 'product_types:read', 'attributes:read'],
    );
    const row = await screen.findByTestId('attribute-row-fit');
    expect(within(row).getByText('Slim')).toBeTruthy();
    expect(within(row).queryByRole('textbox')).toBeNull();
  });
});

describe('adding an attribute from the product editor', () => {
  const NOTHING = { has_variants: false, product_attributes: [], variant_attributes: [] };
  const EDIT_TYPE = [...ALL, 'product_types:write'];
  const loaded = (request: Sent) =>
    request.path === '/product/prd_1' && request.method === 'GET'
      ? json(200, product({ attributes: [] }))
      : undefined;
  const posted = (sent: Sent[], end: string) =>
    sent.filter((item) => item.method !== 'GET' && item.path.endsWith(end));

  it('keeps the card for a type without attributes (AC-F06-67)', async () => {
    render(`${BASE}/products/prd_1`, NOTHING, loaded, EDIT_TYPE);
    await screen.findByText('This product type has no product attributes.');
    const card = screen.getByRole('region', { name: 'Attributes' });
    expect(within(card).getByRole('button', { name: 'Edit product type' })).toBeTruthy();
    expect(within(card).getByRole('button', { name: 'Add attribute' })).toBeTruthy();
  });

  it('shows only the message without product_types:write (AC-F06-67)', async () => {
    render(`${BASE}/products/prd_1`, NOTHING, loaded);
    expect(await screen.findByText('This product type has no product attributes.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Edit product type' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Add attribute' })).toBeNull();
  });

  it('assigns to the type and keeps unsaved changes (AC-F06-68)', async () => {
    const user = userEvent.setup();
    const withDefault = { ...FIT, default_value: { plain_text: 'Regular' } } as Attribute;
    let type: Record<string, unknown> = {
      ...PRODUCT_TYPE,
      ...NOTHING,
      product_attributes: [assign(CARE, 1)],
      product_count: 3,
    };
    const sent = render(
      `${BASE}/products/prd_1`,
      {},
      (request) => {
        if (request.path === '/attribute') return json(200, page([withDefault, CARE]));
        if (request.method !== 'GET' && request.path.startsWith('/product-type/pty_1')) {
          type = { ...type, product_attributes: [assign(CARE, 1), assign(FIT, 2)] };
          return json(200, type);
        }
        if (request.path === '/product-type/pty_1') return json(200, type);
        return loaded(request);
      },
      EDIT_TYPE,
    );
    await user.type(await screen.findByLabelText('Care'), 'Wash cold');
    await user.click(screen.getByRole('button', { name: 'Add attribute' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add attribute' });
    expect(
      within(dialog).getByText('This adds the attribute to all products of type Apparel.'),
    ).toBeTruthy();
    // No attributes:write: only existing attributes can be picked.
    expect(within(dialog).queryByRole('button', { name: 'Create attribute' })).toBeNull();
    await user.click(await within(dialog).findByRole('checkbox', { name: /Fit/ }));
    expect(within(dialog).queryByText(/Apply default values/)).toBeNull();
    await user.click(within(dialog).getByRole('button', { name: 'Assign' }));

    expect(await screen.findByLabelText('Fit')).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByLabelText<HTMLInputElement>('Care').value).toBe('Wash cold');
    expect(screen.getByRole('button', { name: 'Save' })).toBeTruthy();
    // The product itself is not saved.
    const writes = sent.filter(
      (item) => item.method !== 'GET' && !item.path.startsWith('/ui-i18n'),
    );
    expect(writes).toEqual([
      {
        method: 'POST',
        path: '/product-type/pty_1/assign-attributes',
        body: { level: 'product', items: [{ attribute: 'atr_fit' }] },
      },
    ]);
  });

  it('creates an attribute and assigns it (AC-F06-69)', async () => {
    const user = userEvent.setup();
    let type: Record<string, unknown> = { ...PRODUCT_TYPE, ...NOTHING };
    const sent = render(
      `${BASE}/products/prd_1`,
      {},
      (request) => {
        if (request.path === '/attribute' && request.method === 'POST') return json(201, ORIGIN);
        if (request.method !== 'GET' && request.path.startsWith('/product-type/pty_1')) {
          type = { ...type, product_attributes: [assign(ORIGIN, 1)] };
          return json(200, type);
        }
        if (request.path === '/product-type/pty_1') return json(200, type);
        return loaded(request);
      },
      [...EDIT_TYPE, 'attributes:write'],
    );
    await user.click(await screen.findByRole('button', { name: 'Add attribute' }));
    await user.click(await screen.findByRole('button', { name: 'Create attribute' }));
    const dialog = await screen.findByRole('dialog', { name: 'Create attribute' });
    await user.type(within(dialog).getByLabelText('Name'), 'Origin');
    await user.click(within(dialog).getByRole('button', { name: 'Create and assign' }));
    expect(await screen.findByLabelText('Origin')).toBeTruthy();
    expect(posted(sent, '/attribute')[0]?.body).toMatchObject({ name: 'Origin' });
    expect(sent.filter((item) => item.method !== 'GET').at(-1)?.body).toEqual({
      level: 'product',
      items: [{ attribute: 'atr_origin' }],
    });
  });
});

describe('managing what is missing without leaving the product (F25 §12.8.2)', () => {
  const SWATCH = definition('atr_shade', 'Shade', { input_type: 'swatch' });
  const swatch = (id: string, name: string, hex: string) => ({
    ...attributeValue(id, name),
    usage_count: 0,
    swatch: { hex, asset: null },
  });

  function renderSwatch(permissions: string[]) {
    let values = [swatch('val_red', 'Red', '#ff0000')];
    return render(
      `${BASE}/products/prd_1`,
      {
        has_variants: false,
        product_attributes: [assign(CARE, 1), assign(SWATCH, 2)],
        variant_attributes: [],
      },
      (request) => {
        if (request.path === '/attribute') return json(200, page([CARE, SWATCH]));
        if (request.path === '/attribute/atr_shade') return json(200, SWATCH);
        if (request.path === '/attribute-value' && request.method === 'POST') {
          values = [...values, swatch('val_teal', 'Teal', '#008080')];
          return json(201, values[1]);
        }
        if (request.path === '/attribute-value') return json(200, page(values));
        return request.path === '/product/prd_1'
          ? json(200, product({ attributes: [] }))
          : undefined;
      },
      permissions,
    );
  }

  it('adds a value in a dialog and offers it right after (AC-F06-70)', async () => {
    const user = userEvent.setup();
    const sent = renderSwatch([...ALL, 'attributes:write']);
    const before = window.location.pathname;
    await user.type(await screen.findByLabelText('Care'), 'Wash cold');
    const opener = screen.getByRole('button', { name: 'Manage values: Shade' });
    await user.click(opener);
    const dialog = await screen.findByRole('dialog', { name: 'Manage values: Shade' });

    // Escape in the new row closes the row, not the dialog.
    await user.click(within(dialog).getByRole('button', { name: 'Add value' }));
    await user.type(within(dialog).getByRole('textbox', { name: 'New value name' }), 'x{Escape}');
    expect(within(dialog).queryByRole('textbox', { name: 'New value name' })).toBeNull();

    await user.click(within(dialog).getByRole('button', { name: 'Add value' }));
    const name = within(dialog).getByRole('textbox', { name: 'New value name' });
    await user.clear(name);
    await user.type(name, 'Teal{Enter}');
    expect(await within(dialog).findByRole('button', { name: /^Edit .*Teal/ })).toBeTruthy();
    // ⌘S in the dialog leaves the product under it alone.
    await user.keyboard('{Meta>}s{/Meta}');
    await user.click(within(dialog).getByRole('button', { name: 'Close' }));

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    await waitFor(() => {
      expect(document.activeElement).toBe(opener);
    });
    await user.click(await screen.findByRole('radio', { name: 'Teal' }));
    expect(screen.getByRole('radio', { name: 'Teal' }).getAttribute('aria-checked')).toBe('true');
    expect(screen.getByLabelText<HTMLInputElement>('Care').value).toBe('Wash cold');
    expect(window.location.pathname).toBe(before);
    expect(sent.some((item) => item.path === '/product/prd_1' && item.method !== 'GET')).toBe(
      false,
    );
  });

  it('hides "Manage values" without attributes:write', async () => {
    renderSwatch(ALL);
    expect(await screen.findByRole('radio', { name: 'Red' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Manage values: Shade' })).toBeNull();
  });

  it('edits the product type in a dialog and keeps unsaved changes (AC-F06-71)', async () => {
    const user = userEvent.setup();
    let type: Record<string, unknown> = {
      ...PRODUCT_TYPE,
      has_variants: false,
      product_attributes: [],
      variant_attributes: [],
    };
    const sent = render(
      `${BASE}/products/prd_1`,
      {},
      (request) => {
        if (request.path === '/attribute') return json(200, page([FIT, CARE]));
        if (request.path === '/product-type/pty_1/assign-attributes') {
          type = { ...type, product_attributes: [assign(FIT, 1)] };
          return json(200, type);
        }
        if (request.path === '/product-type/pty_1') return json(200, type);
        return request.path === '/product/prd_1'
          ? json(200, product({ attributes: [] }))
          : undefined;
      },
      [...ALL, 'product_types:write'],
    );
    const name = await screen.findByLabelText<HTMLInputElement>('Name');
    await user.type(name, ' new');
    const typed = name.value;
    await user.click(await screen.findByRole('button', { name: 'Edit product type' }));
    const dialog = await screen.findByRole('dialog', { name: 'Edit product type: Apparel' });
    expect(within(dialog).queryByRole('button', { name: 'Create attribute' })).toBeNull();
    await user.click(within(dialog).getByRole('button', { name: /^Assign/ }));
    const assignDialog = await screen.findByRole('dialog', { name: 'Assign attributes' });
    await user.click(await within(assignDialog).findByRole('checkbox', { name: /Fit/ }));
    await user.click(within(assignDialog).getByRole('button', { name: 'Assign' }));

    expect(await within(dialog).findByTestId('assignment-fit')).toBeTruthy();
    await user.click(within(dialog).getByRole('button', { name: 'Close' }));
    expect(await screen.findByLabelText('Fit')).toBeTruthy();
    expect(screen.getByLabelText<HTMLInputElement>('Name').value).toBe(typed);
    expect(sent.some((item) => item.path === '/product/prd_1' && item.method !== 'GET')).toBe(
      false,
    );
  });
});

describe('attributes on the variant page', () => {
  it('puts the options first and saves a changed option', async () => {
    const user = userEvent.setup();
    const one = variant(1, {
      attributes: [holds(COLOR, { id: 'val_red', slug: 'red', name: 'Red' })],
    });
    const sent = render(
      `${BASE}/products/prd_1/variants/var_1`,
      {
        ...TYPE,
        has_variants: true,
        variant_attributes: [
          assign(FIT, 0, { is_variant_selection: false, selection_display: 'auto' }),
          OPTION,
        ],
      },
      (request) => {
        if (request.path === '/product/prd_1') return json(200, product({}, [one, variant(2)]));
        if (request.path === '/variant/var_1') return json(200, { ...one, warnings: [] });
        return undefined;
      },
    );
    const options = await screen.findByRole('region', { name: 'Variant options' });
    await user.click(within(options).getByRole('combobox'));
    await user.click(await screen.findByRole('option', { name: /Blue/ }));
    await user.click(await screen.findByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(sent.some((item) => item.method === 'PATCH')).toBe(true);
    });
    expect(sent.find((item) => item.method === 'PATCH')?.body).toEqual({
      expected_version: 1,
      attributes: [{ attribute: 'atr_color', dropdown: { value: 'val_blue' } }],
    });
  });
});

describe('merging attribute values after a conflict', () => {
  const merge = (mine: Record<string, unknown>, theirs: Record<string, unknown>) =>
    threeWayMerge(
      { attributes: { a: 1, b: 1 } },
      { attributes: mine },
      { attributes: theirs },
      {
        attributes: MAP_ENTRIES,
      },
    );

  it('merges changes to different attributes and asks about the same one', () => {
    expect(merge({ a: 2, b: 1 }, { a: 1, b: 3 })).toMatchObject({
      conflicts: [],
      merged: { attributes: { a: 2, b: 3 } },
    });
    expect(merge({ a: 2, b: 1 }, { a: 3, b: 1 }).conflicts).toEqual(['attributes']);
  });
});
