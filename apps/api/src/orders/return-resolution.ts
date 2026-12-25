import { ApiError, encodePublicId, type ReturnResolutionPreview } from '@commerce/contracts';
import { and, db, eq, inArray, schema, sql } from '@commerce/db';
import { currencyDecimals, formatAmount, parseAmount, toNumeric } from '../payments/money.js';
import { exchangeLinesOf, priceExchange, type ExchangeLine } from './exchanges.js';
import type { OrderDependencies } from './ports.js';
import { computeRefund, ratioOf, type ComputedRefund } from './refunds.js';
import { orlId, type OrderRow } from './support.js';

// F18.11 BR-F18-56, BR-F18-57: what completing a return does, worked out once. `return.complete`
// executes the plan; `return.preview_resolution` shows it.

type LineRow = schema.OrderLineRow;
type ReturnRow = schema.OrderReturnRow;
type ReturnLineRow = schema.OrderReturnLineRow;
type UnitsOf = (line: ReturnLineRow) => number;

const units = (value: string | null | undefined) => parseAmount(value ?? '0');

/** The refundable value of `quantity` units of a line (§8.12.1 share of its total). */
export async function valueOf(line: LineRow, quantity: number, currency: string): Promise<bigint> {
  const places = await currencyDecimals(currency);
  const n = line.quantity - line.quantity_cancelled;
  if (n <= 0) return 0n;
  return ratioOf(units(line.total_price_gross_amount), BigInt(quantity), BigInt(n), places);
}

/** The part of a return that goes back one way: its units, their value and the fees it carries. */
export type ResolutionPart = {
  /** One entry per order line: a return may hold several lines of one order line. */
  lines: { order_line_id: string; quantity: number }[];
  value: bigint;
  fees: bigint;
};

export type ResolutionPlan = {
  refund: ResolutionPart | null;
  storeCredit: ResolutionPart | null;
  exchange:
    | (ResolutionPart & {
        wanted: ExchangeLine[];
        returned: { returnLineId: string; orderLineId: string; quantity: number }[];
      })
    | null;
};

/**
 * BR-F18-57: the fees go on the refund first, then on the store credit, then on the exchange
 * credit; a part never carries more fees than its value.
 */
export async function planResolution(
  row: ReturnRow,
  lines: readonly ReturnLineRow[],
  unitsOf: UnitsOf,
): Promise<ResolutionPlan> {
  const acting = lines.filter((line) => unitsOf(line) > 0);
  const orderLines =
    acting.length === 0
      ? []
      : await db
          .select()
          .from(schema.orderLine)
          .where(
            inArray(
              schema.orderLine.id,
              acting.map((line) => line.order_line_id),
            ),
          );
  const byId = new Map(orderLines.map((line) => [line.id, line]));
  let feesLeft = row.fees_waived
    ? 0n
    : units(row.restocking_fee_amount) + units(row.return_shipping_fee_amount);

  const part = async (chosen: readonly ReturnLineRow[]): Promise<ResolutionPart> => {
    const quantities = new Map<string, number>();
    let value = 0n;
    for (const line of chosen) {
      quantities.set(line.order_line_id, (quantities.get(line.order_line_id) ?? 0) + unitsOf(line));
      value += await valueOf(byId.get(line.order_line_id) as LineRow, unitsOf(line), row.currency);
    }
    const fees = feesLeft < value ? feesLeft : value;
    feesLeft -= fees;
    return {
      lines: [...quantities].map(([id, quantity]) => ({ order_line_id: orlId(id), quantity })),
      value,
      fees,
    };
  };

  const refundLines = acting.filter((line) => line.resolution === 'refund');
  const creditLines = acting.filter((line) => line.resolution === 'store_credit');
  const wanted = exchangeLinesOf(lines, unitsOf);
  const exchanged = acting.filter((line) => wanted.some((entry) => entry.returnLineId === line.id));
  const refund = refundLines.length > 0 ? await part(refundLines) : null;
  const storeCredit = creditLines.length > 0 ? await part(creditLines) : null;
  const exchange =
    exchanged.length > 0
      ? {
          ...(await part(exchanged)),
          wanted,
          returned: exchanged.map((line) => ({
            returnLineId: line.id,
            orderLineId: line.order_line_id,
            quantity: unitsOf(line),
          })),
        }
      : null;
  return { refund, storeCredit, exchange };
}

/** The refund `return.complete` asks for: a part without its fees, by one method. */
export const refundInput = <Method extends 'original_payment' | 'manual' | 'store_credit'>(
  part: ResolutionPart,
  method: Method,
) => ({
  lines: part.lines,
  include_shipping: false,
  ...(part.fees > 0n ? { fees: toNumeric(part.fees) } : {}),
  method,
  split_mode: 'latest_first' as const,
});

/**
 * The refunds of a refund part. Money taken outside the store (cash on delivery, a bank transfer)
 * cannot go back through the payment: what the payments cannot return is a `manual` refund that
 * staff pay out, as for a cancellation. The lines go with the first refund. Only money the
 * customer paid is split; anything above it is refused as for any refund.
 */
export async function computeReturnRefunds(
  deps: OrderDependencies,
  order: OrderRow,
  part: ResolutionPart,
): Promise<{ method: 'original_payment' | 'manual'; computed: ComputedRefund }[]> {
  const amount = part.value - part.fees;
  const online = (await deps.payments.refundable(order.id)).reduce(
    (total, transaction) => total + transaction.available,
    0n,
  );
  const [manual] = await db
    .select({ amount: sql<string>`coalesce(sum(${schema.orderRefund.amount}), 0)::text` })
    .from(schema.orderRefund)
    .where(
      and(
        eq(schema.orderRefund.order_id, order.id),
        eq(schema.orderRefund.method, 'manual'),
        inArray(schema.orderRefund.status, ['granted', 'pending', 'succeeded']),
      ),
    );
  const paid = units(order.total_charged_amount) - units(manual?.amount);
  if (amount <= online || amount > paid) {
    const computed = await computeRefund(deps, order, refundInput(part, 'original_payment'));
    return [{ method: 'original_payment', computed }];
  }
  // The whole amount, checked against what is left to refund on the order.
  const whole = await computeRefund(deps, order, refundInput(part, 'manual'));
  if (online <= 0n) return [{ method: 'manual', computed: whole }];
  return [
    {
      method: 'original_payment',
      computed: await computeRefund(deps, order, refundInput(part, 'original_payment'), {
        amount: online,
      }),
    },
    {
      method: 'manual',
      computed: await computeRefund(
        deps,
        order,
        { lines: [], include_shipping: false, method: 'manual', split_mode: 'latest_first' },
        { amount: amount - online },
      ),
    },
  ];
}

type Problem = ReturnResolutionPreview['problems'][number];

const PROBLEMS: Record<string, Problem> = {
  NOTHING_TO_REFUND: 'nothing_to_refund',
  AMOUNT_GREATER_THAN_AVAILABLE: 'amount_not_available',
  STORE_CREDIT_REQUIRES_CUSTOMER: 'customer_required',
};

/** §9.6 `return.preview_resolution`: the plan in money, with what completion would refuse. */
export async function previewResolution(
  deps: OrderDependencies,
  order: OrderRow,
  row: ReturnRow,
  lines: readonly ReturnLineRow[],
): Promise<ReturnResolutionPreview> {
  const keepItem = row.return_method === 'keep_item';
  const basis =
    row.status === 'requested'
      ? 'requested'
      : !keepItem && lines.some((line) => line.quantity_received > 0)
        ? 'received'
        : row.status === 'received'
          ? 'received'
          : 'approved';
  const plan = await planResolution(row, lines, (line) => line[`quantity_${basis}`]);
  const places = await currencyDecimals(row.currency);
  const money = (value: bigint) => formatAmount(value, places);
  const problems = new Set<Problem>();

  const attempt = async <T>(run: () => Promise<T>): Promise<T | null> => {
    try {
      return await run();
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;
      problems.add(PROBLEMS[error.items[0]?.code ?? ''] ?? 'not_refundable');
      return null;
    }
  };

  const refunds: ReturnResolutionPreview['refunds'] = [];
  if (plan.refund && plan.refund.value > plan.refund.fees) {
    const part = plan.refund;
    const computed = await attempt(() => computeReturnRefunds(deps, order, part));
    if (computed === null) {
      refunds.push({
        method: 'original_payment',
        amount: money(part.value - part.fees),
        fees: money(part.fees),
        lines: [],
      });
    }
    for (const refund of computed ?? []) {
      refunds.push({
        method: refund.method,
        amount: money(refund.computed.amount),
        fees: money(refund.computed.fees),
        lines: refund.computed.lines.map((entry) => ({
          order_line_id: orlId(entry.line.id),
          quantity: entry.quantity,
          amount: money(entry.gross),
        })),
      });
    }
  }

  let storeCredit: ReturnResolutionPreview['store_credit'] = null;
  if (plan.storeCredit && plan.storeCredit.value > plan.storeCredit.fees) {
    const part = plan.storeCredit;
    const computed = await attempt(() =>
      computeRefund(deps, order, refundInput(part, 'store_credit')),
    );
    storeCredit = {
      amount: money(computed?.amount ?? part.value - part.fees),
      bonus: money(computed?.bonus ?? 0n),
      fees: money(part.fees),
    };
  }

  let exchange: ReturnResolutionPreview['exchange'] = null;
  if (plan.exchange) {
    const priced = await priceExchange(deps, order, plan.exchange.wanted);
    if (priced.lines.some((line) => !line.purchasable)) problems.add('exchange_unavailable');
    const credit = plan.exchange.value - plan.exchange.fees;
    const total = priced.totals.totalGross;
    exchange = {
      lines: plan.exchange.wanted.map((entry) => {
        const line = priced.lines.find((candidate) => candidate.lineId === entry.returnLineId);
        return {
          return_line_id: encodePublicId('rtl', entry.returnLineId),
          variant_id: encodePublicId('var', entry.variantId),
          product_name: line?.productName ?? '',
          variant_name: line?.variantName ?? null,
          quantity: entry.quantity,
          total: money(line?.taxed.gross ?? 0n),
        };
      }),
      total: money(total),
      credit: money(credit),
      difference: money(total - credit),
      fees: money(plan.exchange.fees),
    };
  }
  return {
    currency: row.currency,
    basis,
    refunds,
    store_credit: storeCredit,
    exchange,
    problems: [...problems],
  };
}
