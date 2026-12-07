import type { ChangeTypeImpact, Product } from '@commerce/contracts';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { renderDashboard } from './dashboard-fixture';
import { PRODUCT_TYPE, attributeValue, json, page, product, variant } from './products-fixture';

/** F07.15: the change-type wizard (§12.5) and the duplicate modal (§8.9). */

type Sent = { method: string; path: string; body: Record<string, unknown> };

const BASE = '/demo/webshop/production';
const EDITOR = [
  'products:read',
  'products:write',
  'products:publish',
  'products:delete',
  'product_types:read',
  'attributes:read',
];

function render(handle: (sent: Sent) => Response | undefined, permissions: string[] = EDITOR) {
  const sent: Sent[] = [];
  const view = renderDashboard(`${BASE}/products/prd_1`, {
    permissions,
    handle: (url, init) => {
      const full = new URL(url, 'http://x');
      if (!full.pathname.startsWith('/env/api/')) return undefined;
      if (full.pathname.startsWith('/env/api/dashboard')) return undefined;
      const entry: Sent = {
        method: init?.method ?? 'GET',
        path: full.pathname,
        body:
          typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : {},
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

async function openMenu(user: ReturnType<typeof userEvent.setup>, item: string) {
  await user.click(await screen.findByRole('button', { name: 'More actions' }));
  await user.click(await screen.findByRole('button', { name: item }));
}

const SOURCE: Product = product(
  { product_type: { id: 'pty_1', name: 'Apparel', kind: 'standard', has_variants: true } },
  [variant(1), variant(2)],
);
const FOOTWEAR = {
  ...PRODUCT_TYPE,
  id: 'pty_2',
  name: 'Footwear',
  variant_attributes: [
    {
      ...PRODUCT_TYPE.variant_attributes[1],
      attribute: { id: 'att_shoe', slug: 'shoe-size', name: 'Shoe size', input_type: 'dropdown' },
    },
  ],
};
const GIFT = { ...PRODUCT_TYPE, id: 'pty_3', name: 'Gift card', kind: 'gift_card' };
const SERVICE = {
  ...PRODUCT_TYPE,
  id: 'pty_4',
  name: 'Repair',
  kind: 'service',
  has_variants: false,
};

function impact(selection: ChangeTypeImpact['selection'], collisions: string[][] = []) {
  return {
    old_type: { id: 'pty_1', name: 'Apparel', kind: 'standard' },
    new_type: { id: 'pty_2', name: 'Footwear', kind: 'standard' },
    product_attributes_kept: [{ attribute: 'att_material', name: 'Material' }],
    product_attributes_removed: [{ attribute: 'att_fit', name: 'Fit', value_preview: 'Regular' }],
    product_attributes_missing_required: [{ attribute: 'att_sole', name: 'Sole' }],
    variant_attributes_kept: [],
    variant_attributes_removed: [{ attribute: 'att_size', name: 'Size', variants_with_value: 2 }],
    selection,
    signature_collisions: collisions,
    shipping_change: { from: true, to: true },
    tax_class_change: false,
    kind_change: null,
    digital_content_to_remove: 0,
    removed_value_count: 3,
  } satisfies ChangeTypeImpact;
}

const cell = (n: number, value: string | null) => ({
  variant: `var_${String(n)}`,
  attribute: 'att_shoe',
  status: value === null ? ('missing' as const) : ('mapped' as const),
  value,
});

describe('change product type wizard', () => {
  it('reviews the impact, maps selection values and confirms the deletion (§12.5)', async () => {
    const user = userEvent.setup();
    const changed = {
      ...SOURCE,
      product_type: { ...SOURCE.product_type, id: 'pty_2', name: 'Footwear' },
      version: 2,
    };
    const view = render((sent) => {
      if (sent.path === '/env/api/product/prd_1' && sent.method === 'GET') return json(200, SOURCE);
      if (sent.path === '/env/api/product-type')
        return json(200, page([PRODUCT_TYPE, FOOTWEAR, GIFT, SERVICE]));
      if (sent.path === '/env/api/product-type/pty_2') return json(200, FOOTWEAR);
      if (sent.path === '/env/api/attribute-value')
        return json(200, page([attributeValue('atv_42', '42'), attributeValue('atv_43', '43')]));
      if (sent.path === '/env/api/product/change-type') {
        const mapping = (sent.body['selection_value_mapping'] ?? []) as {
          variant: string;
          value: string;
        }[];
        const value = (n: number) => {
          const found = mapping.find((entry) => entry.variant === `var_${String(n)}`);
          return found ? (found.value === 'atv_42' ? '42' : '43') : null;
        };
        const same = value(1) !== null && value(1) === value(2);
        if (sent.body['dry_run'] === true) {
          return json(200, {
            dry_run: true,
            impact: impact(
              [cell(1, value(1)), cell(2, value(2))],
              same ? [['var_1', 'var_2']] : [],
            ),
            product: null,
          });
        }
        return json(200, { dry_run: false, impact: impact([]), product: changed, warnings: [] });
      }
      return undefined;
    });
    await openMenu(user, 'Change product type…');
    const dialog = await screen.findByRole('dialog');

    // Step 1: the current type and a gift-card type cannot be picked.
    expect(within(dialog).getByText('Current type')).toBeTruthy();
    expect(
      within(dialog).getByText(
        'A Standard product cannot become a Gift card product. Create a new product instead.',
      ),
    ).toBeTruthy();
    expect(
      within(dialog).getByText('This type has no variants and the product has 2.'),
    ).toBeTruthy();
    expect(
      within(dialog).getByRole<HTMLButtonElement>('button', { name: /Gift card/ }).disabled,
    ).toBe(true);
    await user.click(within(dialog).getByRole('button', { name: /Footwear/ }));

    // Step 2: the impact of the dry run.
    expect(await within(dialog).findByText('Fit: Regular')).toBeTruthy();
    expect(within(dialog).getByText('Size: 2 variants')).toBeTruthy();
    expect(within(dialog).getByText('Material')).toBeTruthy();
    expect(within(dialog).getByText('Sole')).toBeTruthy();
    expect(within(dialog).getByText('Choose a value for every variant.')).toBeTruthy();
    const next = within(dialog).getByRole<HTMLButtonElement>('button', { name: 'Next' });
    expect(next.disabled).toBe(true);

    // "Apply to all" gives both variants the same value: a collision.
    await user.click(within(dialog).getByRole('combobox', { name: 'Apply to all: Shoe size' }));
    await user.click(await screen.findByRole('option', { name: '42' }));
    expect(
      await within(dialog).findByText(
        'Some variants would have the same values. Give each one a different combination.',
      ),
    ).toBeTruthy();
    expect(next.disabled).toBe(true);

    // A different value for the second variant resolves it.
    await user.click(
      await within(dialog).findByRole('combobox', { name: 'Value of Shoe size for Red / 2' }),
    );
    await user.click(await screen.findByRole('option', { name: '43' }));
    await waitFor(() => {
      expect(next.disabled).toBe(false);
    });
    const lastDry = view.sent.filter((item) => item.path === '/env/api/product/change-type').at(-1);
    expect(lastDry?.body).toMatchObject({
      product: 'prd_1',
      product_type: 'pty_2',
      dry_run: true,
      selection_value_mapping: [
        { attribute: 'att_shoe', variant: 'var_1', value: 'atv_42' },
        { attribute: 'att_shoe', variant: 'var_2', value: 'atv_43' },
      ],
    });
    await user.click(next);

    // Step 3: the deletion needs the checkbox.
    const confirm = within(dialog).getByRole<HTMLButtonElement>('button', {
      name: 'Change type',
    });
    expect(confirm.disabled).toBe(true);
    await user.click(
      within(dialog).getByRole('checkbox', {
        name: 'I understand that 3 attribute values will be permanently deleted',
      }),
    );
    await user.click(confirm);
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    const applied = view.sent.filter((item) => item.path === '/env/api/product/change-type').at(-1);
    expect(applied?.body).toMatchObject({ dry_run: false, confirm: true, product_type: 'pty_2' });
  });
});

describe('duplicate modal', () => {
  it('sends the SKU strategy and the chosen options, then opens the copy (§8.9)', async () => {
    const user = userEvent.setup();
    const copy = product({ id: 'prd_2', name: 'Copy of Classic Tee', status: 'draft' });
    const view = render((sent) => {
      if (sent.path === '/env/api/product/prd_1' && sent.method === 'GET') return json(200, SOURCE);
      if (sent.path === '/env/api/product/prd_1/duplicate')
        return json(200, { product: copy, bulk_operation: null });
      if (sent.path === '/env/api/product/prd_2') return json(200, copy);
      return undefined;
    });
    await openMenu(user, 'Duplicate…');
    const dialog = await screen.findByRole('dialog');
    // Without inventory:adjust the stock option is not offered.
    expect(within(dialog).queryByRole('checkbox', { name: 'Stock locations' })).toBeNull();
    expect(
      within(dialog)
        .getByRole('checkbox', { name: 'Barcodes (GTIN, ISBN, MPN)' })
        .getAttribute('data-state'),
    ).toBe('unchecked');
    await user.click(within(dialog).getByRole('radio', { name: 'Generate from a template' }));
    const template = within(dialog).getByLabelText('SKU template');
    await user.clear(template);
    await user.type(template, 'TEE-{{seq:2}');
    await user.click(within(dialog).getByRole('checkbox', { name: 'Tags' }));
    await user.click(within(dialog).getByRole('checkbox', { name: 'Barcodes (GTIN, ISBN, MPN)' }));
    await user.click(within(dialog).getByRole('button', { name: 'Duplicate' }));
    expect(await screen.findByRole('heading', { name: 'Copy of Classic Tee' })).toBeTruthy();
    const sent = view.sent.find((item) => item.path === '/env/api/product/prd_1/duplicate');
    expect(sent?.body).toMatchObject({
      name: 'Copy of Classic Tee',
      sku_strategy: 'template',
      sku_template: 'TEE-{seq:2}',
      tags: false,
      barcodes: true,
      categories: true,
      stock: false,
    });
  });

  it('offers the stock locations with inventory:adjust', async () => {
    const user = userEvent.setup();
    render(
      (sent) =>
        sent.path === '/env/api/product/prd_1' && sent.method === 'GET'
          ? json(200, SOURCE)
          : undefined,
      [...EDITOR, 'inventory:adjust'],
    );
    await openMenu(user, 'Duplicate…');
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('checkbox', { name: 'Stock locations' }));
    expect(
      within(dialog).getByText('Creates stock rows with quantity 0 in the same warehouses.'),
    ).toBeTruthy();
  });
});
