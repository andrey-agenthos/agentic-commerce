import { randomUUID } from 'node:crypto';
import { decodePublicId, encodePublicId } from '@commerce/contracts';
import { db, newId, sql } from '@commerce/db';
import { expect } from 'vitest';
import type { EventContext } from '../../src/attributes/support.js';
import {
  insertOrder,
  type OrderLineSnapshot,
  type OrderSnapshot,
} from '../../src/orders/create.js';
import type {
  CancellationRefundLine,
  OrderDiscountReleases,
  OrderPaymentFacts,
  OrderPaymentRequest,
  OrderPayments,
  OrderRefunds,
  RefundExecution,
  RefundableTransaction,
  StoreNumbering,
} from '../../src/orders/ports.js';
import { ordId, orlId } from '../../src/orders/support.js';
import { uniqueName, type CatalogApp, type Json } from './catalog-app.js';

// Fixtures of the order tests of F18.5 (cancellation) and F18.6 (fulfillment): an in-memory F16
// port, observed F13 / F18.9 stubs, and helpers for warehouses, variants, stock and orders.

export const numbering: StoreNumbering = {
  formats: {
    order: { format: '{seq}', start: 7001, reset: 'never', scope: 'environment' },
    draft_order: { format: 'D-{seq}', start: 1, reset: 'never', scope: 'environment' },
    invoice: { format: 'FV/{seq}', start: 1, reset: 'never', scope: 'environment' },
    credit_note: { format: 'KOR/{seq}', start: 1, reset: 'never', scope: 'environment' },
    return: { format: 'R-{seq:4}', start: 1, reset: 'never', scope: 'environment' },
    fulfillment: { format: '{order_number}-{seq}', start: 1, reset: 'per_order', scope: 'order' },
  },
  timeZone: 'Europe/Sarajevo',
  nonProductionPrefix: null,
};

const parse = (amount: string) => BigInt(Math.round(Number(amount) * 10_000));

/** F16 as orders see it, in memory: what is charged and authorized per order, and the calls. */
export class MemoryPayments implements OrderPayments {
  readonly facts = new Map<string, { charged: bigint; authorized: bigint }>();
  readonly calls: { kind: string; orderId: string; amount?: bigint }[] = [];
  charge(orderId: string, amount: string) {
    const current = this.facts.get(orderId) ?? { charged: 0n, authorized: 0n };
    this.facts.set(orderId, { ...current, charged: current.charged + parse(amount) });
  }
  authorize(orderId: string, amount: string) {
    const current = this.facts.get(orderId) ?? { charged: 0n, authorized: 0n };
    this.facts.set(orderId, { ...current, authorized: current.authorized + parse(amount) });
  }
  summary(orderId: string): Promise<OrderPaymentFacts | null> {
    const facts = this.facts.get(orderId);
    return Promise.resolve(facts ? { ...facts, methodSummary: 'Visa •4242' } : null);
  }
  capture(_context: EventContext, orderId: string, amount: bigint) {
    const current = this.facts.get(orderId) ?? { charged: 0n, authorized: 0n };
    const take = amount < current.authorized ? amount : current.authorized;
    this.facts.set(orderId, {
      charged: current.charged + take,
      authorized: current.authorized - take,
    });
    this.calls.push({ kind: 'capture', orderId, amount });
    return Promise.resolve<OrderPaymentRequest[]>([
      { transactionId: newId(), amount: take, status: 'success' },
    ]);
  }
  voidRemaining(_context: EventContext, orderId: string) {
    const current = this.facts.get(orderId) ?? { charged: 0n, authorized: 0n };
    this.facts.set(orderId, { ...current, authorized: 0n });
    this.calls.push({ kind: 'void', orderId, amount: current.authorized });
    return Promise.resolve<OrderPaymentRequest[]>(
      current.authorized > 0n
        ? [{ transactionId: newId(), amount: current.authorized, status: 'success' }]
        : [],
    );
  }
  cancelOffline(_context: EventContext, orderId: string) {
    this.calls.push({ kind: 'cancel_offline', orderId });
    return Promise.resolve(0);
  }
  markAsPaid(): Promise<OrderPaymentRequest> {
    return Promise.reject(new Error('unused'));
  }

  // F18.9 refunds: transactions with what they can still refund, and the requests per refund.
  readonly transactions: (RefundableTransaction & { orderId: string })[] = [];
  readonly executions = new Map<string, RefundExecution[]>();
  /** The provider's answer to the next refund requests (default: success). */
  outcomes: ('success' | 'failure' | 'pending')[] = [];
  /** Charges `amount` on a new transaction of the order (newer than the earlier ones). */
  pay(orderId: string, amount: string, name = 'Visa •4242', transactionId: string = newId()) {
    this.charge(orderId, amount);
    this.transactions.push({
      orderId,
      transactionId,
      name,
      createdAt: new Date(Date.now() + this.transactions.length * 1000),
      available: parse(amount),
    });
    return transactionId;
  }
  refundable(orderId: string): Promise<RefundableTransaction[]> {
    return Promise.resolve(
      this.transactions
        .filter((t) => t.orderId === orderId && t.available > 0n)
        .map((t) => ({
          transactionId: t.transactionId,
          name: t.name,
          createdAt: t.createdAt,
          available: t.available,
        })),
    );
  }
  refund(
    _context: EventContext,
    request: { transactionId: string; amount: bigint; orderRefundId: string },
  ): Promise<OrderPaymentRequest> {
    const transaction = this.transactions.find((t) => t.transactionId === request.transactionId);
    if (!transaction || transaction.available < request.amount) {
      return Promise.reject(new Error('AMOUNT_GREATER_THAN_AVAILABLE'));
    }
    const outcome = this.outcomes.shift() ?? 'success';
    const status =
      outcome === 'success' ? 'succeeded' : outcome === 'failure' ? 'failed' : 'pending';
    if (status !== 'failed') transaction.available -= request.amount;
    if (status === 'succeeded') this.unCharge(transaction.orderId, request.amount);
    const list = this.executions.get(request.orderRefundId) ?? [];
    list.push({
      transactionId: request.transactionId,
      requestEventId: newId(),
      amount: request.amount,
      status,
      pspReference: status === 'succeeded' ? `RF-${String(list.length + 1)}` : null,
      failureReason: status === 'failed' ? 'Card expired' : null,
    });
    this.executions.set(request.orderRefundId, list);
    this.calls.push({ kind: 'refund', orderId: transaction.orderId, amount: request.amount });
    return Promise.resolve({
      transactionId: request.transactionId,
      amount: request.amount,
      status: outcome,
    });
  }
  /** The provider reports the result of a pending refund request later. */
  resolve(orderRefundId: string, result: 'succeeded' | 'failed') {
    for (const execution of this.executions.get(orderRefundId) ?? []) {
      if (execution.status !== 'pending') continue;
      execution.status = result;
      const transaction = this.transactions.find(
        (t) => t.transactionId === execution.transactionId,
      );
      if (!transaction) continue;
      if (result === 'succeeded') this.unCharge(transaction.orderId, execution.amount);
      else transaction.available += execution.amount;
    }
  }
  refundExecutions(orderRefundId: string): Promise<RefundExecution[]> {
    return Promise.resolve((this.executions.get(orderRefundId) ?? []).map((e) => ({ ...e })));
  }
  private unCharge(orderId: string, amount: bigint) {
    const current = this.facts.get(orderId) ?? { charged: 0n, authorized: 0n };
    this.facts.set(orderId, { ...current, charged: current.charged - amount });
  }
}

/** The F18.9 refund port, observed. */
export class ObservedRefunds implements OrderRefunds {
  readonly granted: {
    orderId: string;
    amount: bigint;
    execute: boolean;
    lines: readonly CancellationRefundLine[];
    settlement?: boolean;
  }[] = [];
  grantCancellationRefund(
    _context: EventContext,
    order: { id: string },
    refund: {
      amount: bigint;
      execute: boolean;
      lines: readonly CancellationRefundLine[];
      settlement?: boolean;
    },
  ) {
    this.granted.push({ orderId: order.id, ...refund });
    return Promise.resolve({ refundId: newId() });
  }
}

/** The F13 release port, observed. */
export class ObservedReleases implements OrderDiscountReleases {
  readonly released: string[] = [];
  release(_context: EventContext, order: { id: string }) {
    this.released.push(order.id);
    return Promise.resolve();
  }
}

// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- the caller names the body shape
export const ok = <T = Json>(result: { status: number; body: Json }, status = 200): T => {
  expect(result.status, JSON.stringify(result.body)).toBe(status);
  return result.body as unknown as T;
};

export const ORDER_TEST_PERMISSIONS = [
  'orders:read',
  'orders:write',
  'orders:cancel',
  'orders:refund',
  'orders:fulfill',
  'orders:settings',
  'channels:read',
  'channels:write',
  'warehouses:read',
  'warehouses:write',
  'inventory:read',
  'inventory:adjust',
  'inventory:settings',
  'checkouts:write',
  'products:read',
  'products:write',
  'product_types:read',
  'product_types:write',
  'attributes:read',
  'attributes:write',
  'payments:capture',
];

/** Warehouses, variants, stock and orders of one test app. */
export function orderWorld(
  app: CatalogApp,
  token: () => string,
  deps: Parameters<typeof insertOrder>[0],
) {
  let sequence = 0;
  let typeId: string | undefined;
  const post = (url: string, body: Json = {}) => app.call(token(), 'POST', url, body);

  const warehouse = async () =>
    ok<{ id: string; uuid: string }>(
      await post('/warehouse', {
        name: uniqueName('Order WH'),
        address: {
          street_address_1: 'Kralja Petra I 12',
          city: 'Banja Luka',
          postal_code: '78000',
          country: 'BA',
        },
        opening_hours: { regular: { mon: [{ open: '09:00', close: '17:00' }] } },
      }),
      201,
    );

  const variant = async () => {
    typeId ??= ok<{ id: string }>(
      await post('/product-type', { name: uniqueName('Type'), has_variants: true }),
      201,
    ).id;
    const made = await post('/product', {
      product_type: typeId,
      name: uniqueName('Item'),
      primary_category: encodePublicId('cat', randomUUID()),
      variants: [{ sku: `ORD-${String((sequence += 1))}-${randomUUID().slice(0, 6)}` }],
    });
    return (ok<{ variants: { id: string }[] }>(made, 201).variants[0] as { id: string }).id;
  };

  const setStock = async (variantId: string, warehouseId: string, quantity: number) =>
    ok(
      await post('/inventory/adjust', {
        items: [
          {
            variant_id: variantId,
            warehouse_id: warehouseId,
            set_quantity: quantity,
            reason_code: 'count_correction',
          },
        ],
      }),
    );

  const stockOf = async (variantId: string, warehouseId: string) => {
    const found = await app.inEnvironment(() =>
      db.execute<{ on_hand: number; allocated: number }>(sql`
        select quantity_on_hand as on_hand, quantity_allocated as allocated from stock
        where variant_id = ${decodePublicId('var', variantId)}::uuid
          and warehouse_id = ${decodePublicId('wh', warehouseId)}::uuid`),
    );
    return found.rows[0] ?? { on_hand: 0, allocated: 0 };
  };

  let channelSeq = 0;
  const channel = async (warehouses: { id: string }[], settings: Json = {}) => {
    const made = await app.seedChannel(`OR${String((channelSeq += 1))}`, 'BAM');
    if (warehouses.length > 0) {
      ok(
        await post('/channel-warehouse/assign', {
          channel_id: made.id,
          warehouse_ids: warehouses.map((w) => w.id),
        }),
      );
    }
    if (Object.keys(settings).length > 0) {
      ok(await app.call(token(), 'PATCH', `/channel/${made.id}/order-settings`, settings));
    }
    return made;
  };

  type Line = Omit<OrderLineSnapshot, 'unitPriceNet' | 'unitPriceGross' | 'productName'> & {
    unitGross: string;
    unitNet?: string;
    productName?: string;
  };
  /** Places an order (insertOrder) and allocates its stock lines through F10. */
  const order = async (
    on: { uuid: string; code?: string },
    lines: Line[],
    allocate = true,
    extra: Partial<Omit<OrderSnapshot, 'lines'>> = {},
  ) => {
    const placed = await app.inEnvironment(() =>
      insertOrder(
        deps,
        {
          requestId: 'req_test',
          principal: { actor: { type: 'system', id: null } },
          environmentId: app.env.id,
          environmentKind: 'production',
        },
        {
          channelId: on.uuid,
          channelCode: on.code ?? 'OR',
          currency: 'BAM',
          customerEmail: 'ana@example.com',
          ...extra,
          lines: lines.map((line) => ({
            ...line,
            productName: line.productName ?? 'Linen shirt',
            unitPriceGross: line.unitGross,
            unitPriceNet: line.unitNet ?? line.unitGross,
          })),
        },
      ),
    );
    const rows = await app.inEnvironment(() =>
      db.execute<{ id: string; variant_id: string | null; quantity: number }>(
        sql`select id, variant_id, quantity from order_line where order_id = ${placed.id} order by sort`,
      ),
    );
    const stockLines = rows.rows.filter((row) => row.variant_id !== null);
    if (allocate && stockLines.length > 0) {
      ok(
        await post('/inventory/allocate-order', {
          order: {
            id: ordId(placed.id),
            number: placed.number,
            channel_id: encodePublicId('chn', on.uuid),
            origin: 'checkout',
            lines: stockLines.map((row) => ({
              id: orlId(row.id),
              variant_id: encodePublicId('var', row.variant_id as string),
              quantity: row.quantity,
            })),
          },
        }),
      );
    }
    return {
      uuid: placed.id,
      id: ordId(placed.id),
      number: placed.number as string,
      lines: rows.rows.map((row) => orlId(row.id)),
    };
  };

  return { post, warehouse, variant, setStock, stockOf, channel, order };
}
