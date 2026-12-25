import { decodePublicId, encodePublicId, orderGet, type Order } from '@commerce/contracts';
import { asc, db, eq, isNull, runCrossEnv, runInScope, schema, sql } from '@commerce/db';
import { jobContext } from '../checkout/auto-complete.js';
import type { OperationContext, OperationHandlers } from '../gateway/handlers.js';
import { invoke } from '../gateway/invoke.js';
import { openAmountOf } from './gift-card-line.js';
import type { giftCardHandlers } from './gift-card.handlers.js';
import { loadSettings } from './settings.js';

// F13.13 §8.11.5 purchase issuance: the worker queues paid orders and new fulfillments in
// `gift_card_order_work`; this job reads each order through `order.get` and issues one card per
// gift-card unit not issued yet (idempotent per order line and unit), at payment or at fulfillment
// as `gift_card_issue_on` says. Amount: the line's gross unit price, for an open amount the
// `metadata.gift_card.amount` the shopper entered (checked at checkout); recipient, sender,
// message and `send_at` from the line's `metadata.gift_card` (§8.11.5 checkout line metadata).
// Physical cards (a gift-card line that requires shipping) are issued `pending` at payment, whatever
// `gift_card_issue_on` says, and activated as their units are fulfilled (§7.4, §8.11.5). Pending
// cards of units cancelled since (the order cancelled, or units removed by an edit) are deactivated.

export const GIFT_CARDS_ISSUE_JOB = 'gift_cards.issue';
const MAX_ATTEMPTS = 5;
const BATCH = 100;

type Environment = { id: string; organization_id: string; store_id: string; type: string };
type WorkRow = schema.GiftCardOrderWorkRow;
type Cards = Pick<
  ReturnType<typeof giftCardHandlers>,
  'issuePurchased' | 'activate' | 'deactivate'
>;
type Kind = 'paid' | 'fulfilled';

type Line = Order['lines'][number];
type GiftMeta = {
  recipient_name?: unknown;
  recipient_email?: unknown;
  sender_name?: unknown;
  message?: unknown;
  send_at?: unknown;
};

const text = (value: unknown, max: number) =>
  typeof value === 'string' && value.trim() !== '' ? value.trim().slice(0, max) : null;

/** Whether a line bought gift cards (F18 marks it, or its product type is a gift card). */
export const isGiftCardLine = (line: Line) =>
  line.is_gift_card || line.product_type_kind === 'gift_card';

/** A physical gift card is shipped: its line requires shipping (F07 `is_gift_card_physical`). */
export const isPhysicalCardLine = (line: Line) => line.is_shipping_required;

/** The order is paid in full now (a later edit can add an amount still due). */
export const isFullyPaid = (order: Order) =>
  order.paid_at !== null &&
  (order.payment.charge_status === 'full' || order.payment.charge_status === 'overcharged') &&
  Number(order.payment.amount_due) <= 0;

/** Units of a line that should hold a card at this point (`payment` or `fulfillment`). */
export function unitsDue(line: Line, issueOn: 'payment' | 'fulfillment'): number {
  const bought = line.quantity - line.quantity_cancelled;
  if (issueOn === 'payment') return Math.max(0, bought);
  return Math.max(
    0,
    Math.min(bought, line.quantity_fulfilled + line.quantity_in_pending_fulfillments),
  );
}

function cardInput(order: Order, line: Line) {
  const meta = ((line.metadata as Record<string, unknown> | null)?.['gift_card'] ?? {}) as GiftMeta;
  const sendAt = text(meta.send_at, 40);
  const validSend = sendAt !== null && !Number.isNaN(Date.parse(sendAt)) ? sendAt : null;
  return {
    currency: order.currency,
    initial_balance: openAmountOf(line.metadata) ?? line.unit_price.gross,
    code: null,
    is_promotional: false,
    source: 'manual' as const,
    require_pin: undefined,
    send_at: validSend,
    send_now: true,
    note: null,
    external_reference: null,
    issued_to_customer_id: order.customer?.is_guest === false ? order.customer.id : null,
    issued_to_email: order.customer_email ?? order.customer?.email ?? null,
    recipient_name: text(meta.recipient_name, 200),
    recipient_email: text(meta.recipient_email, 320),
    sender_name: text(meta.sender_name, 200),
    personal_message: text(meta.message, 500),
  };
}

/**
 * Issues the cards of one order that are due at this point (`kind` of the queued work) and, at a
 * fulfillment, activates the physical cards of fulfilled units; answers how many cards were issued
 * or activated.
 */
export async function issueOrderCards(
  order: Order,
  kind: Kind,
  issueOn: 'payment' | 'fulfillment',
  cards: Cards,
  context: OperationContext,
): Promise<number> {
  const orderId = decodePublicId('ord', order.id);
  const channelId = decodePublicId('chn', order.channel.id);
  if (!orderId || !channelId) return 0;
  const wanted: Kind = issueOn === 'payment' ? 'paid' : 'fulfilled';
  // `paid` work also comes from a cancellation, an edit or a payment change (re-read); it issues
  // only while the order is fully paid, so a card added by an edit waits for the difference to be
  // paid (`order.updated` with `charge_status` full queues the order again). A fulfillment issues
  // as before.
  const mayIssue = kind === 'fulfilled' || isFullyPaid(order);
  let done = 0;
  for (const line of order.lines.filter(isGiftCardLine)) {
    const lineId = decodePublicId('orl', line.id);
    if (!lineId) continue;
    const physical = isPhysicalCardLine(line);
    // E-cards at the store's moment; physical cards are all issued (pending) once the order is paid.
    let due = 0;
    if (!mayIssue) due = 0;
    else if (physical) due = unitsDue(line, 'payment');
    else if (kind === wanted) due = unitsDue(line, issueOn);
    // One issuer per line at a time; the count of its cards is the unit index (key line:unit).
    await db.execute(sql`select pg_advisory_xact_lock(hashtext(${`gift_card_line:${lineId}`}))`);
    // Cards deactivated for cancelled units no longer hold a unit: a unit added back gets a new one.
    const [have] = await db
      .select({
        all: sql<number>`count(*)::int`,
        released: sql<number>`(count(*) filter (where ${schema.giftCard.status} = 'deactivated'
          and ${schema.giftCard.deactivation_reason} in ('order_cancelled', 'order_line_cancelled')))::int`,
      })
      .from(schema.giftCard)
      .where(eq(schema.giftCard.source_order_line_id, lineId));
    const live = (have?.all ?? 0) - (have?.released ?? 0);
    const variantId = line.variant_id ? (decodePublicId('var', line.variant_id) ?? null) : null;
    for (let unit = live; unit < due; unit += 1) {
      await cards.issuePurchased(cardInput(order, line), context, {
        orderId,
        orderLineId: lineId,
        variantId,
        channelId,
        physical,
      });
      done += 1;
    }
    if (physical && kind === 'fulfilled')
      done += await activateFulfilled(line, lineId, cards, context);
    if (physical) done += await deactivateCancelled(order, line, lineId, cards, context);
  }
  return done;
}

/**
 * §7.4 pending → deactivated: a line keeps at most as many live cards as units not cancelled; the
 * newest pending cards beyond that are deactivated (reason `order_cancelled`, or
 * `order_line_cancelled` when the order lives on). Active cards are never touched here.
 */
async function deactivateCancelled(
  order: Order,
  line: Line,
  lineId: string,
  cards: Cards,
  context: OperationContext,
): Promise<number> {
  const rows = await db
    .select({ id: schema.giftCard.id, status: schema.giftCard.status })
    .from(schema.giftCard)
    .where(eq(schema.giftCard.source_order_line_id, lineId))
    .orderBy(asc(schema.giftCard.created_at), asc(schema.giftCard.id));
  const active = rows.filter((row) => row.status === 'active').length;
  const pending = rows.filter((row) => row.status === 'pending');
  const keep = Math.max(0, unitsDue(line, 'payment') - active);
  const reason = order.status === 'cancelled' ? 'order_cancelled' : 'order_line_cancelled';
  let deactivated = 0;
  for (const row of pending.slice(keep).reverse()) {
    await cards.deactivate({ id: encodePublicId('gc', row.id), reason }, context);
    deactivated += 1;
  }
  return deactivated;
}

/** §7.4 pending → active: as many physical cards of the line as it has fulfilled units. */
async function activateFulfilled(
  line: Line,
  lineId: string,
  cards: Cards,
  context: OperationContext,
): Promise<number> {
  const fulfilled = unitsDue(line, 'fulfillment');
  const rows = await db
    .select({ id: schema.giftCard.id, status: schema.giftCard.status })
    .from(schema.giftCard)
    .where(eq(schema.giftCard.source_order_line_id, lineId))
    .orderBy(asc(schema.giftCard.created_at), asc(schema.giftCard.id));
  const released = rows.filter((row) => row.status !== 'pending').length;
  const pending = rows.filter((row) => row.status === 'pending');
  let activated = 0;
  for (const row of pending.slice(0, Math.max(0, fulfilled - released))) {
    await cards.activate({ id: encodePublicId('gc', row.id), reason: 'order_fulfilled' }, context);
    activated += 1;
  }
  return activated;
}

/** The `gift_cards.issue` job: every environment with queued orders. */
export function giftCardPurchaseJob(handlers: OperationHandlers, cards: Cards) {
  async function drain(environment: Environment, now: Date): Promise<number> {
    const settings = await loadSettings(environment.id);
    const rows = await db
      .select()
      .from(schema.giftCardOrderWork)
      .where(isNull(schema.giftCardOrderWork.processed_at))
      .orderBy(asc(schema.giftCardOrderWork.created_at))
      .limit(BATCH);
    const context = jobContext(environment);
    context.operation = GIFT_CARDS_ISSUE_JOB;
    context.principal.permissions = new Set(['orders:read', 'gift_cards:write']);
    let issued = 0;
    for (const row of rows) {
      try {
        await db.transaction(async () => {
          // Holds the work row: a re-queue (cancellation, edit) that lands while the order is
          // read waits and resets `processed_at` after this run, so it is not lost.
          const [held] = await db
            .select({ processed_at: schema.giftCardOrderWork.processed_at })
            .from(schema.giftCardOrderWork)
            .where(eq(schema.giftCardOrderWork.id, row.id))
            .for('update');
          if (!held || held.processed_at !== null) return;
          const order = await invoke(
            handlers,
            orderGet,
            { id: encodePublicId('ord', row.order_id) },
            context,
          );
          issued += await issueOrderCards(
            order,
            row.kind,
            settings.gift_card_issue_on,
            cards,
            context,
          );
          await markDone(row, now);
        });
      } catch (error) {
        const attempts = row.attempts + 1;
        await db
          .update(schema.giftCardOrderWork)
          .set({
            attempts,
            last_error: (error instanceof Error ? error.message : String(error)).slice(0, 500),
            ...(attempts >= MAX_ATTEMPTS ? { processed_at: now } : {}),
          })
          .where(eq(schema.giftCardOrderWork.id, row.id));
      }
    }
    return issued;
  }

  return {
    async tick(now = new Date()): Promise<number> {
      const environments = await runCrossEnv('gift_card_issue_scan', async () => {
        const found = await db.execute<Environment>(sql`
          select e.id, e.organization_id, e.store_id, e.type from environment e
           where exists (select 1 from gift_card_order_work w
                          where w.environment_id = e.id and w.processed_at is null)`);
        return found.rows;
      });
      let total = 0;
      for (const environment of environments) {
        total += await runInScope(
          {
            kind: 'environment',
            organizationId: environment.organization_id,
            environmentId: environment.id,
          },
          () => drain(environment, now),
        );
      }
      return total;
    },
  };
}

async function markDone(row: WorkRow, now: Date) {
  await db
    .update(schema.giftCardOrderWork)
    .set({ processed_at: now, attempts: row.attempts + 1 })
    .where(eq(schema.giftCardOrderWork.id, row.id));
}
