import type { Attribute } from '@commerce/contracts';
import { QueryClient } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it } from 'vitest';
import { Providers } from '../src/app/providers';
import {
  AttributeCell,
  AttributeFilter,
  AttributeRenderer,
  convertUnit,
  draftFromValue,
  resolvePaste,
  toAttributeEntry,
  validateDraft,
  type AttributeDraft,
  type EditorContext,
  type FilterCondition,
  type RendererAssignment,
} from '../src/features/attributes';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
const PAGE_INFO = {
  has_next_page: false,
  has_previous_page: false,
  start_cursor: null,
  end_cursor: null,
};

export function attribute(overrides: Partial<Attribute>): Attribute {
  return {
    id: 'atr_x',
    attribute_type: 'product_type',
    input_type: 'dropdown',
    entity_type: null,
    reference_type_ids: [],
    name: 'X',
    slug: 'x',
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
    value_count: 3,
    usage_count: 0,
    assigned_type_count: 1,
    translations: [],
    metadata: {},
    private_metadata: {},
    version: 1,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

const value = (id: string, name: string, slug = name.toLowerCase()) => ({
  id,
  attribute_id: 'atr_col',
  name,
  slug,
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

type Call = { method: string; url: string; body: string };

function fakeFetch(preferences: Record<string, unknown> = {}) {
  const calls: Call[] = [];
  const fetchFn = (input: string | URL | Request, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    const method = init?.method ?? 'GET';
    calls.push({ method, url, body: typeof init?.body === 'string' ? init.body : '' });
    if (url.startsWith('/env/api/user-preference')) {
      if (method === 'PUT') return Promise.resolve(json(200, { ok: true }));
      return Promise.resolve(json(200, { values: preferences, defaults: [] }));
    }
    if (url.startsWith('/env/api/attribute-value')) {
      return Promise.resolve(
        json(200, {
          items: [value('atv_cot', 'Cotton'), value('atv_lin', 'Linen')],
          page_info: PAGE_INFO,
        }),
      );
    }
    return Promise.resolve(json(404, { errors: [] }));
  };
  return { calls, fetchFn };
}

function contextFor(fetchFn: typeof fetch, permissions: string[]): EditorContext {
  return {
    client: { baseUrl: '', fetch: fetchFn, environmentId: 'env_prod' },
    timeZone: 'UTC',
    canCreateValues: (attr) =>
      permissions.includes(
        typeof attr.input_config['inline_values_require_permission'] === 'string'
          ? attr.input_config['inline_values_require_permission']
          : 'products:write',
      ),
  };
}

function renderWith(ui: React.ReactElement) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<Providers queryClient={queryClient}>{ui}</Providers>);
}

const fabric = { id: 'grp_fab', slug: 'fabric-care', name: 'Fabric & Care' };
const fit = { id: 'grp_fit', slug: 'fit', name: 'Fit' };
const GROUPS = [
  { id: 'grp_fit', sort_order: 1, is_collapsed_by_default: false },
  { id: 'grp_fab', sort_order: 0, is_collapsed_by_default: true },
];

const material = attribute({ id: 'atr_mat', slug: 'material', name: 'Material' });
const care = attribute({
  id: 'atr_care',
  slug: 'care',
  name: 'Care instructions',
  input_type: 'plain_text',
  input_config: { max_length: 20, regex: '^[A-Z0-9-]+$', regex_message: 'Use upper-case code' },
});
const cut = attribute({ id: 'atr_cut', slug: 'cut', name: 'Cut', input_type: 'plain_text' });

const ASSIGNMENTS: RendererAssignment[] = [
  { attribute: cut, sort_order: 2, group: fit, required: false },
  { attribute: material, sort_order: 0, group: fabric, required: true },
  { attribute: care, sort_order: 1, group: fabric, required: false },
];

function Host({
  assignments,
  context,
  initial = {},
  onValues,
  ...rest
}: {
  assignments: RendererAssignment[];
  context: EditorContext;
  initial?: Record<string, AttributeDraft>;
  onValues?: (values: Record<string, AttributeDraft>) => void;
  readOnly?: boolean;
  showErrors?: boolean;
  publishMissing?: string[];
}) {
  const [values, setValues] = useState(initial);
  return (
    <AttributeRenderer
      context={context}
      assignments={assignments}
      groups={GROUPS}
      values={values}
      onChange={(id, draft) => {
        const next = { ...values, [id]: draft };
        setValues(next);
        onValues?.(next);
      }}
      {...rest}
    />
  );
}

describe('attribute renderer: grouping (AC-F06-51)', () => {
  it('renders one card per group in group order and honours collapsed-by-default', async () => {
    const { fetchFn } = fakeFetch();
    renderWith(
      <Host assignments={ASSIGNMENTS} context={contextFor(fetchFn, ['products:write'])} />,
    );
    await screen.findByLabelText('Cut');
    const cards = screen
      .getAllByRole('region')
      .map((card) => card.getAttribute('aria-label'))
      .filter((label) => label === 'Fabric & Care' || label === 'Fit');
    expect(cards).toEqual(['Fabric & Care', 'Fit']);
    // Fabric & Care is collapsed by default: its fields are not rendered.
    expect(screen.queryByLabelText('Care instructions')).toBeNull();
    expect(screen.getByLabelText('Cut')).toBeInTheDocument();
  });

  it('remembers the collapsed state per user', async () => {
    const user = userEvent.setup();
    const { fetchFn, calls } = fakeFetch({ 'attributes.collapsed_groups': { grp_fab: false } });
    renderWith(
      <Host assignments={ASSIGNMENTS} context={contextFor(fetchFn, ['products:write'])} />,
    );
    // The stored preference overrides the group default: Fabric & Care is open.
    expect(await screen.findByLabelText('Care instructions')).toBeInTheDocument();
    const fitCard = screen.getByRole('region', { name: 'Fit' });
    await user.click(within(fitCard).getByRole('button', { expanded: true }));
    expect(screen.queryByLabelText('Cut')).toBeNull();
    await waitFor(() => {
      const put = calls.find((call) => call.method === 'PUT');
      expect(JSON.parse(put?.body ?? '{}')).toEqual({
        items: [{ key: 'attributes.collapsed_groups', value: { grp_fab: false, grp_fit: true } }],
      });
    });
  });

  it('shows required attributes with a star and the publish-gate hint, not an error', async () => {
    const { fetchFn } = fakeFetch({ 'attributes.collapsed_groups': { grp_fab: false } });
    renderWith(
      <Host assignments={ASSIGNMENTS} context={contextFor(fetchFn, ['products:write'])} />,
    );
    const row = await screen.findByTestId('attribute-row-material');
    expect(within(row).getByText('Required to publish')).toBeInTheDocument();
    expect(within(row).queryByRole('alert')).toBeNull();
  });

  it('turns missing required fields red after a publish attempt and lists them', async () => {
    const { fetchFn } = fakeFetch({ 'attributes.collapsed_groups': { grp_fab: false } });
    renderWith(
      <Host
        assignments={ASSIGNMENTS}
        context={contextFor(fetchFn, ['products:write'])}
        publishMissing={['Material']}
      />,
    );
    expect(
      await screen.findByText('Fill in required attributes to publish: Material'),
    ).toBeInTheDocument();
    const row = await screen.findByTestId('attribute-row-material');
    expect(within(row).getByRole('alert')).toHaveTextContent('This field is required to publish.');
  });

  it('validates on blur with the regex message (AC-F06-11) and summarises on save', async () => {
    const user = userEvent.setup();
    const { fetchFn } = fakeFetch({ 'attributes.collapsed_groups': { grp_fab: false } });
    const { rerender } = renderWith(
      <Host assignments={ASSIGNMENTS} context={contextFor(fetchFn, ['products:write'])} />,
    );
    await user.type(await screen.findByLabelText('Care instructions'), 'abc');
    await user.tab();
    expect(await screen.findByText('Use upper-case code')).toBeInTheDocument();
    rerender(
      <Providers queryClient={new QueryClient()}>
        <Host
          assignments={ASSIGNMENTS}
          context={contextFor(fetchFn, ['products:write'])}
          initial={{ atr_care: { kind: 'text', value: 'abc' } }}
          showErrors
        />
      </Providers>,
    );
    expect(await screen.findByText('Fix 1 field before saving')).toBeInTheDocument();
  });

  it('renders formatted values without editors in read-only mode', async () => {
    const { fetchFn } = fakeFetch({ 'attributes.collapsed_groups': { grp_fab: false } });
    renderWith(
      <Host
        assignments={ASSIGNMENTS}
        context={contextFor(fetchFn, [])}
        readOnly
        initial={{
          atr_mat: { kind: 'choice', values: [{ id: 'atv_cot', name: 'Cotton' }] },
          atr_cut: { kind: 'text', value: 'Slim' },
        }}
      />,
    );
    expect(await screen.findByText('Cotton')).toBeInTheDocument();
    expect(screen.getByText('Slim')).toBeInTheDocument();
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.queryByRole('combobox')).toBeNull();
  });

  it('shows the empty state with the host action', async () => {
    const { fetchFn } = fakeFetch();
    renderWith(
      <AttributeRenderer
        context={contextFor(fetchFn, [])}
        assignments={[]}
        groups={[]}
        values={{}}
      />,
    );
    expect(
      await screen.findByText('This product type has no product attributes.'),
    ).toBeInTheDocument();
  });
});

describe('numeric editor (AC-F06-52)', () => {
  const screenSize = attribute({
    id: 'atr_scr',
    slug: 'screen-size',
    name: 'Screen size',
    input_type: 'numeric',
    unit_system: 'length',
    unit: 'in',
    input_config: { decimal_places: 1 },
  });

  it('converts an entry in cm to the attribute unit on blur and saves the converted value', async () => {
    const user = userEvent.setup();
    const { fetchFn } = fakeFetch();
    let latest: Record<string, AttributeDraft> = {};
    renderWith(
      <Host
        assignments={[{ attribute: screenSize, sort_order: 0, group: null, required: false }]}
        context={contextFor(fetchFn, ['products:write'])}
        onValues={(values) => {
          latest = values;
        }}
      />,
    );
    await user.click(await screen.findByRole('combobox', { name: 'Unit of Screen size' }));
    await user.click(await screen.findByRole('option', { name: 'cm' }));
    const input = screen.getByLabelText('Screen size');
    await user.type(input, '39.6');
    await user.tab();
    await waitFor(() => {
      expect(input).toHaveValue('15.6');
    });
    expect(screen.getByText('= 15.6 in')).toBeInTheDocument();
    expect(toAttributeEntry(screenSize, latest['atr_scr']!)).toEqual({
      attribute: 'atr_scr',
      numeric: '15.6',
    });
  });

  it('converts between units', () => {
    expect(convertUnit(39.6, 'cm', 'in', 'length', 1)).toBe('15.6');
    expect(convertUnit(1, 'l', 'ml', 'volume', 0)).toBe('1000');
    expect(convertUnit(212, 'f', 'c', 'temperature', 0)).toBe('100');
  });

  it('checks range, decimals and steps (AC-F06-13)', () => {
    const ranged = attribute({
      input_type: 'numeric',
      unit: 'cm',
      unit_system: 'length',
      input_config: { min: '5', max: '100', decimal_places: 1, step: '0.5' },
    });
    const check = (text: string) =>
      validateDraft(
        ranged,
        { kind: 'numeric', value: text, unit: 'cm' },
        { publish: false, required: false },
      )?.message.source;
    expect(check('120')).toBe('Must be between {min} and {max} {unit}.');
    expect(check('10.25')).toBe('Use at most {count} decimal places.');
    expect(check('10.3')).toBe('Must be in steps of {step}.');
    expect(check('abc')).toBe('Enter a number.');
    expect(check('10.5')).toBeUndefined();
  });
});

describe('inline value creation (AC-F06-55)', () => {
  const restricted = attribute({
    id: 'atr_mat',
    slug: 'material',
    name: 'Material',
    input_config: {
      allow_inline_values: true,
      inline_values_require_permission: 'attributes:write',
    },
  });
  const assignments = [{ attribute: restricted, sort_order: 0, group: null, required: false }];

  it('hides "+ Create" from a user with products:write but without attributes:write', async () => {
    const user = userEvent.setup();
    const { fetchFn } = fakeFetch();
    renderWith(
      <Host assignments={assignments} context={contextFor(fetchFn, ['products:write'])} />,
    );
    const box = await screen.findByRole('combobox', { name: 'Material' });
    await user.type(box, 'Hemp');
    expect(await screen.findByText('No matching values.')).toBeInTheDocument();
    expect(screen.queryByText('+ Create "Hemp"')).toBeNull();
  });

  it('offers "+ Create" with attributes:write and sends {new: name} on save', async () => {
    const user = userEvent.setup();
    const { fetchFn } = fakeFetch();
    let latest: Record<string, AttributeDraft> = {};
    renderWith(
      <Host
        assignments={assignments}
        context={contextFor(fetchFn, ['products:write', 'attributes:write'])}
        onValues={(values) => {
          latest = values;
        }}
      />,
    );
    const box = await screen.findByRole('combobox', { name: 'Material' });
    await user.type(box, 'Hemp');
    await user.click(await screen.findByText('+ Create "Hemp"'));
    expect(await screen.findByText('New')).toBeInTheDocument();
    expect(toAttributeEntry(restricted, latest['atr_mat']!)).toEqual({
      attribute: 'atr_mat',
      dropdown: { value: { new: 'Hemp' } },
    });
  });

  it('picks an existing value from the list', async () => {
    const user = userEvent.setup();
    const { fetchFn } = fakeFetch();
    let latest: Record<string, AttributeDraft> = {};
    renderWith(
      <Host
        assignments={assignments}
        context={contextFor(fetchFn, ['products:write'])}
        onValues={(values) => {
          latest = values;
        }}
      />,
    );
    await user.click(await screen.findByRole('combobox', { name: 'Material' }));
    await user.click(await screen.findByRole('option', { name: 'Linen' }));
    expect(toAttributeEntry(restricted, latest['atr_mat']!)).toEqual({
      attribute: 'atr_mat',
      dropdown: { value: 'atv_lin' },
    });
  });
});

describe('value model', () => {
  it('reads held values and writes the AttributeInput of each type', () => {
    const multi = attribute({ id: 'atr_m', input_type: 'multiselect' });
    const draft = draftFromValue(multi, {
      attribute: { id: 'atr_m' },
      values: [
        { id: 'atv_1', name: 'Cotton' },
        { id: 'atv_2', name: 'Elastane', is_archived: true },
      ],
    });
    expect(toAttributeEntry(multi, draft)).toEqual({
      attribute: 'atr_m',
      multiselect: { values: ['atv_1', 'atv_2'] },
    });
    const bool = attribute({ id: 'atr_b', input_type: 'boolean' });
    expect(toAttributeEntry(bool, { kind: 'boolean', value: false })).toEqual({
      attribute: 'atr_b',
      boolean: false,
    });
    const ref = attribute({ id: 'atr_r', input_type: 'multi_reference', entity_type: 'product' });
    expect(
      toAttributeEntry(ref, { kind: 'reference', values: [{ id: 'prd_1', label: 'Tee' }] }),
    ).toEqual({ attribute: 'atr_r', multi_reference: { ids: ['prd_1'] } });
    const rich = attribute({ id: 'atr_t', input_type: 'rich_text' });
    const richDraft = draftFromValue(rich, {
      attribute: { id: 'atr_t' },
      values: [
        { rich_text: { blocks: [{ type: 'paragraph', data: { text: 'Wash <b>30°</b>' } }] } },
      ],
    });
    expect(toAttributeEntry(rich, richDraft)).toEqual({
      attribute: 'atr_t',
      rich_text: { blocks: [{ type: 'paragraph', data: { text: 'Wash <b>30°</b>' } }] },
    });
    const url = attribute({ id: 'atr_u', input_type: 'url' });
    expect(toAttributeEntry(url, { kind: 'text', value: '  ' })).toEqual({
      attribute: 'atr_u',
      url: null,
    });
  });

  it('validates url, email, date and multiselect rules', () => {
    const problem = (attr: Attribute, draft: AttributeDraft, publish = false) =>
      validateDraft(attr, draft, { publish, required: true, today: new Date('2026-06-01') })
        ?.message.source;
    const url = attribute({
      input_type: 'url',
      input_config: { allowed_schemes: ['https'], allowed_domains: ['*.vimeo.com'] },
    });
    expect(problem(url, { kind: 'text', value: 'http://vimeo.com/x' })).toBe(
      'Only {schemes} links are allowed.',
    );
    expect(problem(url, { kind: 'text', value: 'https://youtube.com/x' })).toBe(
      'Links must point to {domains}.',
    );
    expect(problem(url, { kind: 'text', value: 'https://player.vimeo.com/x' })).toBeUndefined();
    const email = attribute({ input_type: 'email' });
    expect(problem(email, { kind: 'text', value: 'nope' })).toBe('Enter a valid email address.');
    const date = attribute({ input_type: 'date', input_config: { min_date: 'today' } });
    expect(problem(date, { kind: 'text', value: '2026-05-31' })).toBe(
      'Date must be on or after {min}.',
    );
    const multi = attribute({ input_type: 'multiselect', input_config: { max_values: 1 } });
    expect(
      problem(multi, {
        kind: 'choice',
        values: [
          { id: 'a', name: 'A' },
          { id: 'b', name: 'B' },
        ],
      }),
    ).toBe('Select at most {max} values.');
    expect(problem(attribute({ input_type: 'swatch' }), { kind: 'choice', values: [] }, true)).toBe(
      'Select a color.',
    );
    const flag = attribute({ input_type: 'boolean', input_config: { false_means_unset: true } });
    expect(problem(flag, { kind: 'boolean', value: false }, true)).toBe(
      'This field is required to publish.',
    );
  });
});

describe('compact (datagrid) mode', () => {
  const choices = [
    { id: 'atv_red', name: 'Red', slug: 'red' },
    { id: 'atv_blue', name: 'Blue', slug: 'blue' },
  ];
  it('resolves pasted text to values, numbers and booleans', () => {
    const multi = attribute({ input_type: 'multiselect' });
    expect(resolvePaste(multi, 'red, Blue', choices, { yes: 'Yes', no: 'No' })).toEqual({
      ok: true,
      draft: {
        kind: 'choice',
        values: [
          { id: 'atv_red', name: 'Red', hex: null },
          { id: 'atv_blue', name: 'Blue', hex: null },
        ],
      },
    });
    expect(
      resolvePaste(attribute({ input_type: 'dropdown' }), 'Teal', choices, { yes: 'Y', no: 'N' }),
    ).toEqual({ ok: false, reason: 'unresolved', text: 'Teal' });
    expect(
      resolvePaste(attribute({ input_type: 'numeric', unit: 'cm' }), '12,5', [], {
        yes: 'Yes',
        no: 'No',
      }),
    ).toEqual({ ok: true, draft: { kind: 'numeric', value: '12.5', unit: 'cm' } });
    expect(
      resolvePaste(attribute({ input_type: 'boolean' }), 'Da', [], { yes: 'Da', no: 'Ne' }),
    ).toEqual({ ok: true, draft: { kind: 'boolean', value: true } });
  });

  it('shows the display value and marks an unresolvable paste', async () => {
    const { fetchFn } = fakeFetch();
    const material2 = attribute({ id: 'atr_mat', name: 'Material' });
    function Cell() {
      const [draft, setDraft] = useState<AttributeDraft>({
        kind: 'choice',
        values: [{ id: 'atv_cot', name: 'Cotton' }],
      });
      return (
        <AttributeCell
          attribute={material2}
          draft={draft}
          onChange={setDraft}
          context={contextFor(fetchFn, ['products:write'])}
        />
      );
    }
    renderWith(<Cell />);
    const cell = await screen.findByRole('button', { name: 'Edit Material' });
    expect(cell).toHaveTextContent('Cotton');
    const paste = (text: string) =>
      fireEvent.paste(screen.getByRole('button', { name: 'Edit Material' }), {
        clipboardData: { getData: () => text },
      });
    await waitFor(() => {
      paste('Linen');
      expect(screen.getByRole('button', { name: 'Edit Material' })).toHaveTextContent('Linen');
    });
    paste('Wool');
    expect(screen.getByRole('button', { name: 'Edit Material' })).toHaveAttribute(
      'aria-invalid',
      'true',
    );
  });
});

describe('filter mode', () => {
  it('emits {attribute, operator, value} conditions', async () => {
    const user = userEvent.setup();
    const { fetchFn } = fakeFetch();
    const seen: FilterCondition[] = [];
    const color = attribute({ id: 'atr_col', name: 'Color', input_type: 'dropdown' });
    function Filter() {
      const [condition, setCondition] = useState<FilterCondition | null>(null);
      return (
        <AttributeFilter
          attribute={color}
          condition={condition}
          context={contextFor(fetchFn, [])}
          onChange={(next) => {
            seen.push(next);
            setCondition(next);
          }}
        />
      );
    }
    renderWith(<Filter />);
    await user.click(await screen.findByRole('combobox', { name: 'Value' }));
    await user.click(await screen.findByRole('option', { name: 'Cotton' }));
    expect(seen.at(-1)).toEqual({
      attribute: 'atr_col',
      operator: 'any_of',
      value: { value_ids: ['atv_cot'] },
    });
  });

  it('hides attributes that cannot be filtered', () => {
    const { fetchFn } = fakeFetch();
    const { container } = renderWith(
      <AttributeFilter
        attribute={attribute({ input_type: 'rich_text' })}
        condition={null}
        context={contextFor(fetchFn, [])}
        onChange={() => undefined}
      />,
    );
    expect(container.querySelector('[data-testid^="attribute-filter"]')).toBeNull();
  });
});
