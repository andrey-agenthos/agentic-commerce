import { db, schema, sql } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { allocateByWeight } from '../src/checkout/pricing/pipeline.js';
import { uniqueName, type Json } from './support/catalog-app.js';
import {
  ADDRESS,
  errorCode,
  ok,
  raw,
  startCheckoutApp,
  variantOf,
  type CheckoutTestApp,
  type Made,
} from './support/checkout-app.js';

/**
 * F11.14 / BR-F15-06: a bundle in the checkout is a parent line and its component lines; the
 * parent's price is allocated to the components (step 5b, 03 C-01) and the order keeps both.
 */

type Line = {
  id: string;
  line_kind: string;
  quantity: number;
  bundle_parent_line_id: string | null;
  variant: { id: string } | null;
  total: { gross: string };
};
type Checkout = {
  id: string;
  lines: Line[];
  totals: { subtotal: { gross: string }; total: { gross: string } };
  problems: { code: string }[];
};

let t: CheckoutTestApp;
let courier: string;
let suit: Made;
let shirt: Made;
let tie: Made;
let square: Made;
let wedding: Made;
let bundleType: string;

const children = (checkout: Checkout, parent: Line) =>
  checkout.lines.filter((line) => line.bundle_parent_line_id === parent.id);
const parentOf = (checkout: Checkout) =>
  checkout.lines.find((line) => line.line_kind === 'bundle_parent') as Line;

beforeAll(async () => {
  t = await startCheckoutApp('checkout-bundles', {}, [
    'shipping:read',
    'shipping:write',
    'channels:read',
    'channels:write',
    'warehouses:read',
    'warehouses:write',
    'inventory:read',
    'inventory:adjust',
    'inventory:settings',
    'orders:read',
    'orders:write',
    'orders:fulfill',
    'orders:refund',
    'orders:settings',
    'returns:read',
    'returns:write',
    'returns:approve',
    'returns:override_policy',
  ]);
  const warehouse = ok<{ id: string }>(
    await t.call('POST', '/warehouse', {
      name: uniqueName('Banja Luka'),
      address: {
        street_address_1: 'Kralja Petra I 1',
        city: 'Banja Luka',
        postal_code: '78000',
        country: 'BA',
      },
    }),
    201,
  ).id;
  ok(
    await t.call('POST', '/channel-warehouse/assign', {
      channel_id: t.ba.id,
      warehouse_ids: [warehouse],
    }),
  );
  const zone = ok<{ id: string }>(
    await t.call('POST', '/shipping-zone', {
      name: uniqueName('Bosnia and Herzegovina'),
      countries: [{ country: 'BA' }],
      channel_ids: [t.ba.id],
      warehouse_ids: [warehouse],
    }),
    201,
  ).id;
  courier = ok<{ id: string }>(
    await t.call('POST', '/shipping-method', {
      shipping_zone_id: zone,
      name: 'Courier',
      rate_type: 'flat',
      channel_listings: [{ channel_id: t.ba.id, price: '7.00' }],
    }),
    201,
  ).id;
  ok(
    await t.call('PATCH', `/channel-inventory-settings/${t.ba.id}`, {
      reservation_enabled: true,
      reservation_authenticated_enabled: true,
    }),
  );
  await t.settings({ require_billing_address: 'never' });
  bundleType = ok<{ id: string }>(
    await t.call('POST', '/product-type', {
      name: uniqueName('Set'),
      has_variants: false,
      kind: 'bundle',
    }),
    201,
  ).id;
  suit = await t.product('Suit', '1299.00');
  shirt = await t.product('Shirt', '249.00');
  tie = await t.product('Tie', '149.00');
  square = await t.product('Square', '59.00');
  for (const made of [suit, shirt, tie, square]) {
    ok(
      await t.call('POST', '/inventory/adjust', {
        items: [
          {
            variant_id: variantOf(made),
            warehouse_id: warehouse,
            set_quantity: 20,
            reason_code: 'count_correction',
          },
        ],
      }),
    );
  }
  wedding = await t.product('Wedding', '1500.00', { product_type: bundleType });
  ok(
    await t.app.call(t.admin, 'PUT', `/variant/${variantOf(wedding)}/bundle-components`, {
      components: [suit, shirt, tie, square].map((made) => ({
        component_variant_id: variantOf(made),
      })),
    }),
  );
  ok(
    await t.call('PATCH', `/product/${wedding.id}/bundle`, {
      price_strategy: 'sum_minus_percent',
      discount_percent: '10',
    }),
  );
}, 240_000);
afterAll(() => t.app.stop());

describe('step 5b allocation (01 §6.1)', () => {
  it('splits by weight, rounds to the minor unit and gives the remainder to the largest', () => {
    // 1580.40 by list price (F11 §8.10.4 example), in 4-decimal units.
    const parts = allocateByWeight(15_804_000n, [12_990_000n, 2_490_000n, 1_490_000n, 590_000n], 2);
    expect(parts).toEqual([11_691_000n, 2_241_000n, 1_341_000n, 531_000n]);
    const thirds = allocateByWeight(10_000n, [1n, 1n, 1n], 2);
    expect(thirds.reduce((a, b) => a + b, 0n)).toBe(10_000n);
    expect(allocateByWeight(500n, [0n, 0n], 2)).toEqual([500n, 0n]);
  });
});

describe('bundle lines (BR-F15-06)', () => {
  it('adds a bundle as a parent with its components and allocates its price', async () => {
    const checkout = (await t.create({
      lines: [{ variant_id: variantOf(wedding), quantity: 1 }],
    })) as unknown as Checkout;
    const parent = parentOf(checkout);
    expect(parent.variant?.id).toBe(variantOf(wedding));
    const parts = children(checkout, parent);
    expect(parts.map((line) => [line.line_kind, line.variant?.id, line.quantity])).toEqual(
      [suit, shirt, tie, square].map((made) => ['bundle_component', variantOf(made), 1]),
    );
    expect(parts.map((line) => line.total.gross)).toEqual(['1169.10', '224.10', '134.10', '53.10']);
    expect(parent.total.gross).toBe('1580.40');
    expect(checkout.totals.subtotal.gross).toBe('1580.40');

    // The same bundle again adds to the parent; the components follow.
    const twice = ok<Checkout>(
      await t.sf(`/checkout/${checkout.id}/lines`, {
        lines: [{ variant_id: variantOf(wedding), quantity: 1 }],
      }),
    );
    expect(twice.lines).toHaveLength(5);
    expect(children(twice, parentOf(twice)).map((line) => line.quantity)).toEqual([2, 2, 2, 2]);
    expect(twice.totals.subtotal.gross).toBe('3160.80');

    // Components are not edited directly; the parent's quantity sets theirs.
    const component = children(twice, parentOf(twice))[0] as Line;
    const locked = await t.sf(`/checkout/${checkout.id}/lines/update`, {
      lines: [{ line_id: component.id, quantity: 5 }],
    });
    expect(errorCode(locked)).toBe('LINE_NOT_EDITABLE');
    const three = ok<Checkout>(
      await t.sf(`/checkout/${checkout.id}/lines/update`, {
        lines: [{ line_id: parentOf(twice).id, quantity: 3 }],
      }),
    );
    expect(children(three, parentOf(three)).map((line) => line.quantity)).toEqual([3, 3, 3, 3]);
    expect(three.totals.subtotal.gross).toBe('4741.20');

    // Deleting the parent takes its components with it.
    const empty = ok<Checkout>(
      await t.sf(`/checkout/${checkout.id}/lines/update`, {
        lines: [{ line_id: parentOf(three).id, quantity: 0 }],
      }),
    );
    expect(empty.lines).toEqual([]);
  });

  it('refuses a bundle without components or with a component that cannot be bought', async () => {
    const lonely = await t.product('Lonely', '10.00', { product_type: bundleType });
    const none = await t.sf('/checkout', {
      channel: t.ba.id,
      lines: [{ variant_id: variantOf(lonely), quantity: 1 }],
    });
    expect(errorCode(none)).toBe('BUNDLE_COMPONENT_UNAVAILABLE');

    const hidden = await t.product('Hidden', '20.00', {
      channel_listings: [
        {
          channel: t.ba.id,
          is_published: true,
          published_at: new Date(Date.now() - 300_000).toISOString(),
          available_for_purchase_at: new Date(Date.now() + 86_400_000).toISOString(),
        },
      ],
    });
    const broken = await t.product('Broken', '30.00', { product_type: bundleType });
    ok(
      await t.app.call(t.admin, 'PUT', `/variant/${variantOf(broken)}/bundle-components`, {
        components: [suit, hidden].map((made) => ({ component_variant_id: variantOf(made) })),
      }),
    );
    const refused = await t.sf('/checkout', {
      channel: t.ba.id,
      lines: [{ variant_id: variantOf(broken), quantity: 1 }],
    });
    expect(errorCode(refused)).toBe('BUNDLE_COMPONENT_UNAVAILABLE');
    expect((refused.body['errors'] as { details?: Json }[])[0]?.details).toMatchObject({
      component_variant_id: variantOf(hidden),
    });
  });

  it('places an order with the bundle parent and its components (03 C-01)', async () => {
    await t.settings({ completion_payment_requirement: 'none' });
    try {
      const created = await t.create({
        email: 'bundle@example.com',
        shipping_address: ADDRESS,
        lines: [{ variant_id: variantOf(wedding), quantity: 1 }],
      });
      const checkout = ok<Checkout>(
        await t.sf(`/checkout/${created.id}/delivery`, { option_id: courier }),
      );
      expect(checkout.totals.total.gross).toBe('1587.40');
      const done = ok<{ order: { id: string } }>(
        await t.sf(`/checkout/${checkout.id}/complete`, { expected_total_gross: '1587.40' }),
      );
      const order = ok<{
        lines: {
          id: string;
          quantity: number;
          bundle_parent_line_id: string | null;
          total_price: { gross: string };
        }[];
        totals: Json;
      }>(await t.call('GET', `/order/${done.order.id}`));
      const parent = order.lines.find((line) => line.bundle_parent_line_id === null);
      const parts = order.lines.filter((line) => line.bundle_parent_line_id === parent?.id);
      expect(parts.map((line) => line.total_price.gross)).toEqual([
        '1169.10',
        '224.10',
        '134.10',
        '53.10',
      ]);
      expect(parent?.total_price.gross).toBe('1580.40');
      expect(JSON.stringify(order.totals)).toContain('1587.40');

      // Only the components hold stock (BR-F10-54).
      const allocated = await t.app.inEnvironment(() =>
        db
          .select({ variant: schema.stockAllocation.variant_id })
          .from(schema.stockAllocation)
          .where(sql`${schema.stockAllocation.order_id} = ${raw('ord', done.order.id)}`),
      );
      expect(allocated.map((row) => row.variant).sort()).toEqual(
        [suit, shirt, tie, square].map((made) => raw('var', variantOf(made))).sort(),
      );
    } finally {
      await t.settings({ completion_payment_requirement: 'full_authorization' });
    }
  });
});

describe('bundles in fulfillments and returns (BR-F18-41, BR-F11-24)', () => {
  type OrderLine = {
    id: string;
    quantity: number;
    quantity_fulfilled: number;
    quantity_to_fulfill: number;
    fulfillment_status: string;
    bundle_parent_line_id: string | null;
  };
  type Placed = { id: string; status: string; lines: OrderLine[] };
  const first = (result: { body: Json }) =>
    (result.body['errors'] as { code: string; details?: Json }[] | undefined)?.[0];

  it('AC-F11-20: ships and takes back whole bundles only', async () => {
    await t.settings({ completion_payment_requirement: 'none' });
    ok(
      await t.call('PATCH', `/channel/${t.ba.id}/order-settings`, {
        allow_unpaid_fulfillment: true,
        return_requires_approval: true,
      }),
    );
    ok(
      await t.call('PATCH', `/product/${wedding.id}/bundle`, {
        return_policy: 'whole_bundle_only',
      }),
    );
    try {
      const created = await t.create({
        email: 'whole-bundle@example.com',
        shipping_address: ADDRESS,
        lines: [{ variant_id: variantOf(wedding), quantity: 2 }],
      });
      const checkout = ok<Checkout>(
        await t.sf(`/checkout/${created.id}/delivery`, { option_id: courier }),
      );
      const done = ok<{ order: { id: string } }>(
        await t.sf(`/checkout/${checkout.id}/complete`, {
          expected_total_gross: checkout.totals.total.gross,
        }),
      );
      const read = async () => ok<Placed>(await t.call('GET', `/order/${done.order.id}`));
      const order = await read();
      const parent = order.lines.find((line) => line.bundle_parent_line_id === null) as OrderLine;
      const parts = order.lines.filter((line) => line.bundle_parent_line_id === parent.id);
      const [first1, ...others] = parts as [OrderLine, ...OrderLine[]];
      const fulfill = (quantities: [OrderLine, number][], extra: Json = {}) =>
        t.call('POST', `/order/${order.id}/fulfill`, {
          lines: quantities.map(([line, quantity]) => ({ order_line_id: line.id, quantity })),
          ...extra,
        });

      // One component alone does not leave, unless the staff says so.
      const split = await fulfill([[first1, 1]]);
      expect(first(split)).toMatchObject({
        code: 'BUNDLE_INCOMPLETE',
        details: { order_line_id: others[0]?.id, required_quantity: 1 },
      });
      const whole = ok<{ order: Placed; fulfillments: { id: string }[] }>(
        await fulfill(parts.map((line) => [line, 1])),
      );
      // The parent shows the whole bundles its components make up.
      expect(whole.order.lines.find((line) => line.id === parent.id)).toMatchObject({
        quantity_fulfilled: 1,
        quantity_to_fulfill: 1,
        fulfillment_status: 'partially_fulfilled',
      });
      const alone = ok<{ fulfillments: { id: string }[] }>(
        await fulfill([[first1, 1]], { allow_partial_bundle: true }),
      );
      // The rest of the bundle completes it.
      const rest = ok<{ order: Placed; fulfillments: { id: string }[] }>(
        await fulfill(others.map((line) => [line, 1])),
      );
      expect(rest.order.status).toBe('fulfilled');
      expect(rest.order.lines.find((line) => line.id === parent.id)).toMatchObject({
        quantity_to_fulfill: 0,
        fulfillment_status: 'fulfilled',
      });
      for (const { id } of [...whole.fulfillments, ...alone.fulfillments, ...rest.fulfillments]) {
        ok(await t.call('POST', `/fulfillment/${id}/mark-delivered`, {}));
      }

      const eligible = ok<{
        lines: { order_line_id: string; whole_bundle_line_id: string | null }[];
      }>(await t.call('POST', '/return/eligibility', { order_id: order.id }));
      expect(eligible.lines.map((line) => line.whole_bundle_line_id)).toEqual(
        parts.map(() => parent.id),
      );
      const giveBack = (quantities: [OrderLine, number][], extra: Json = {}) =>
        t.call('POST', '/return', {
          order_id: order.id,
          lines: quantities.map(([line, quantity]) => ({
            order_line_id: line.id,
            quantity,
            resolution: 'refund',
          })),
          ...extra,
        });
      const tieOnly = await giveBack([[parts[2] as OrderLine, 1]]);
      expect(first(tieOnly)).toMatchObject({
        code: 'BUNDLE_RETURN_INCOMPLETE',
        details: { bundle_line_id: parent.id, order_line_id: first1.id, required_quantity: 1 },
      });
      const returned = ok<{ id: string; lines: { id: string }[] }>(
        await giveBack(parts.map((line) => [line, 1])),
        201,
      );
      // Approving part of the bundle would split it again.
      const partly = await t.call('POST', `/return/${returned.id}/approve`, {
        lines: [{ return_line_id: returned.lines[0]?.id, quantity_approved: 0 }],
      });
      expect(errorCode(partly)).toBe('BUNDLE_RETURN_INCOMPLETE');
      ok(await t.call('POST', `/return/${returned.id}/approve`, {}));
      // E15: staff with the permission may take one component back.
      ok(await giveBack([[parts[2] as OrderLine, 1]], { override_policy: true }), 201);

      // The money is on the components.
      const refund = await t.call('POST', '/order-refund/calculate', {
        order_id: order.id,
        lines: [{ order_line_id: parent.id, quantity: 1 }],
      });
      expect(first(refund)).toMatchObject({
        code: 'INVALID',
        details: { reason: 'bundle_parent' },
      });
    } finally {
      ok(
        await t.call('PATCH', `/product/${wedding.id}/bundle`, { return_policy: 'per_component' }),
      );
      await t.settings({ completion_payment_requirement: 'full_authorization' });
    }
  });
});

describe('cart merge on sign-in with bundles (§8.10, BR-F15-06)', () => {
  it('adds a bundle to the same bundle and copies one with its components', async () => {
    type Merged = Checkout & { merge_result: { lines_merged: number; lines_skipped: number } };
    const me = await t.shopper();
    await t.create(
      {
        lines: [
          { variant_id: variantOf(wedding), quantity: 1 },
          { variant_id: variantOf(shirt), quantity: 1 },
        ],
      },
      me.token,
    );
    const device = (await t.create({
      lines: [{ variant_id: variantOf(wedding), quantity: 1 }],
    })) as unknown as Checkout;
    const merged = ok<Merged>(
      await t.sf(`/checkout/${device.id}/customer`, {}, { token: me.token }),
    );
    expect(merged.merge_result).toMatchObject({ lines_merged: 2, lines_skipped: 0 });
    const parent = parentOf(merged);
    expect(parent.quantity).toBe(2);
    expect(children(merged, parent).map((line) => line.quantity)).toEqual([2, 2, 2, 2]);
    expect(merged.lines).toHaveLength(6);
    expect(merged.totals.subtotal.gross).toBe('3409.80');

    // A cart without the bundle gets it with its components under a new parent.
    const other = await t.shopper();
    await t.create({ lines: [{ variant_id: variantOf(wedding), quantity: 1 }] }, other.token);
    const fresh = (await t.create({
      lines: [{ variant_id: variantOf(tie), quantity: 1 }],
    })) as unknown as Checkout;
    const copied = ok<Merged>(
      await t.sf(`/checkout/${fresh.id}/customer`, {}, { token: other.token }),
    );
    expect(copied.merge_result).toMatchObject({ lines_merged: 1, lines_skipped: 0 });
    const copiedParent = parentOf(copied);
    expect(children(copied, copiedParent).map((line) => line.variant?.id)).toEqual(
      [suit, shirt, tie, square].map(variantOf),
    );
    expect(copiedParent.total.gross).toBe('1580.40');
    expect(copied.totals.subtotal.gross).toBe('1729.40');
  });
});

describe('bundle choices (BR-F15-06, F11 §8.10.1)', () => {
  type Group = { id: string };
  const field = (result: { body: Json }) =>
    (result.body['errors'] as { field?: string }[] | undefined)?.[0]?.field;

  async function bundleWithChoice(name: string, price: string, definition: Json) {
    const made = await t.product(name, price, { product_type: bundleType });
    const group = ok<Group>(
      await t.call('POST', '/bundle-choice-group', {
        bundle_product_id: made.id,
        name: 'Shirt or square',
        option_variant_ids: [variantOf(shirt), variantOf(square)],
        min_choices: 1,
        max_choices: 1,
        option_surcharges: { [variantOf(shirt)]: { [t.ba.id]: '20.00' } },
      }),
      201,
    );
    ok(
      await t.app.call(t.admin, 'PUT', `/variant/${variantOf(made)}/bundle-components`, {
        components: [{ component_variant_id: variantOf(tie) }, { choice_group_id: group.id }],
      }),
    );
    ok(await t.call('PATCH', `/product/${made.id}/bundle`, definition));
    return { made, group };
  }

  it('asks for the choices, checks them and prices a fixed bundle with its surcharge', async () => {
    const { made, group } = await bundleWithChoice('Pick', '300.00', {
      price_strategy: 'fixed_price',
    });
    const line = (choice: Made | null) => ({
      variant_id: variantOf(made),
      quantity: 1,
      ...(choice === null
        ? {}
        : { bundle_choices: [{ choice_group_id: group.id, variant_ids: [variantOf(choice)] }] }),
    });

    const missing = await t.sf('/checkout', { channel: t.ba.id, lines: [line(null)] });
    expect(errorCode(missing)).toBe('BUNDLE_CHOICES_REQUIRED');
    expect(field(missing)).toBe('lines.0.bundle_choices');
    const outside = await t.sf('/checkout', { channel: t.ba.id, lines: [line(suit)] });
    expect(errorCode(outside)).toBe('BUNDLE_CHOICES_INVALID');
    const notBundle = await t.sf('/checkout', {
      channel: t.ba.id,
      lines: [{ ...line(square), variant_id: variantOf(tie) }],
    });
    expect(errorCode(notBundle)).toBe('INVALID');
    expect(field(notBundle)).toBe('lines.0.bundle_choices');

    const checkout = (await t.create({ lines: [line(square)] })) as unknown as Checkout;
    const parent = parentOf(checkout);
    expect(children(checkout, parent).map((child) => child.variant?.id)).toEqual([
      variantOf(tie),
      variantOf(square),
    ]);
    expect(parent.total.gross).toBe('300.00');

    // The same choice adds to the line; another choice is another line, with its surcharge.
    const more = ok<Checkout>(
      await t.sf(`/checkout/${checkout.id}/lines`, { lines: [line(square), line(shirt)] }),
    );
    const parents = more.lines.filter((entry) => entry.line_kind === 'bundle_parent');
    expect(parents.map((entry) => [entry.quantity, entry.total.gross])).toEqual([
      [2, '600.00'],
      [1, '320.00'],
    ]);
    expect(more.totals.subtotal.gross).toBe('920.00');
  });

  it('prices a computed bundle by the chosen components', async () => {
    const { made, group } = await bundleWithChoice('Mix', '1.00', {
      price_strategy: 'sum_minus_percent',
      discount_percent: '10',
    });
    const checkout = (await t.create({
      lines: [
        {
          variant_id: variantOf(made),
          quantity: 1,
          bundle_choices: [{ choice_group_id: group.id, variant_ids: [variantOf(shirt)] }],
        },
        {
          variant_id: variantOf(made),
          quantity: 1,
          bundle_choices: [{ choice_group_id: group.id, variant_ids: [variantOf(square)] }],
        },
      ],
    })) as unknown as Checkout;
    const parents = checkout.lines.filter((entry) => entry.line_kind === 'bundle_parent');
    // (149 + 249) × 0.9 and (149 + 59) × 0.9.
    expect(parents.map((entry) => entry.total.gross)).toEqual(['358.20', '187.20']);
  });

  it('checks a choice against the condition of its group (§5.8 selector)', async () => {
    const { made, group } = await bundleWithChoice('Any', '300.00', {
      price_strategy: 'fixed_price',
    });
    ok(
      await t.call('PATCH', `/bundle-choice-group/${group.id}`, {
        option_source: 'selector',
        option_selector: { field: 'product', op: 'in', value: [shirt.id, square.id] },
      }),
    );
    const line = (choice: Made) => ({
      variant_id: variantOf(made),
      quantity: 1,
      bundle_choices: [{ choice_group_id: group.id, variant_ids: [variantOf(choice)] }],
    });
    const outside = await t.sf('/checkout', { channel: t.ba.id, lines: [line(suit)] });
    expect(errorCode(outside)).toBe('BUNDLE_CHOICES_INVALID');
    const checkout = (await t.create({ lines: [line(shirt)] })) as unknown as Checkout;
    expect(parentOf(checkout).total.gross).toBe('320.00');
  });
});
