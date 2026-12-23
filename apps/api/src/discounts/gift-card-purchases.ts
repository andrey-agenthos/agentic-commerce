import { decodePublicId, encodePublicId, orderGet, type Order } from '@commerce/contracts';
import { asc, db, eq, isNull, runCrossEnv, runInScope, schema, sql } from '@commerce/db';
import { jobContext } from '../checkout/auto-complete.js';
import type { OperationContext, OperationHandlers } from '../gateway/handlers.js';
import { invoke } from '../gateway/invoke.js';
import type { giftCardHandlers } from './gift-card.handlers.js';
import { loadSettings } from './settings.js';

// F13.13 §8.11.5 purchase issuance: the worker queues paid orders and new fulfillments in
// `gift_card_order_work`; this job reads each order through `order.get` and issues one card per
// gift-card unit not issued yet (idempotent per order line and unit), at payment or at fulfillment
// as `gift_card_issue_on` says. Amount: the line's gross unit price; recipient, sender, message and
// `send_at` from the line's `metadata.gift_card` (§8.11.5 checkout line metadata).

export const GIFT_CARDS_ISSUE_JOB = 'gift_cards.issue';
const MAX_ATTEMPTS = 5;
const BATCH = 100;

type Environment = { id: string; organization_id: string; store_id: string; type: string };
type WorkRow = schema.GiftCardOrderWorkRow;
type Issue = ReturnType<typeof giftCardHandlers>['issuePurchased'];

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
    initial_balance: line.unit_price.gross,
    code: null,
    is_promotional: false,
    source: 'manual' as const,
    require_pin: undefined,
    send_at: validSend,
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

/** Issues the cards of one order that are due; answers how many were issued. */
export async function issueOrderCards(
  order: Order,
  issueOn: 'payment' | 'fulfillment',
  issue: Issue,
  context: OperationContext,
): Promise<number> {
  const orderId = decodePublicId('ord', order.id);
  const channelId = decodePublicId('chn', order.channel.id);
  if (!orderId || !channelId) return 0;
  let issued = 0;
  for (const line of order.lines.filter(isGiftCardLine)) {
    const lineId = decodePublicId('orl', line.id);
    if (!lineId) continue;
    const due = unitsDue(line, issueOn);
    if (due === 0) continue;
    // One issuer per line at a time; the count of its cards is the unit index (key line:unit).
    await db.execute(sql`select pg_advisory_xact_lock(hashtext(${`gift_card_line:${lineId}`}))`);
    const [have] = await db
      .select({ n: sql<number>`count(*)::int` })
      .from(schema.giftCard)
      .where(eq(schema.giftCard.source_order_line_id, lineId));
    const variantId = line.variant_id ? (decodePublicId('var', line.variant_id) ?? null) : null;
    for (let unit = have?.n ?? 0; unit < due; unit += 1) {
      await issue(cardInput(order, line), context, {
        orderId,
        orderLineId: lineId,
        variantId,
        channelId,
      });
      issued += 1;
    }
  }
  return issued;
}

/** The `gift_cards.issue` job: every environment with queued orders. */
export function giftCardPurchaseJob(handlers: OperationHandlers, issue: Issue) {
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
          const wanted = settings.gift_card_issue_on === 'payment' ? 'paid' : 'fulfilled';
          if (row.kind === wanted) {
            const order = await invoke(
              handlers,
              orderGet,
              { id: encodePublicId('ord', row.order_id) },
              context,
            );
            issued += await issueOrderCards(order, settings.gift_card_issue_on, issue, context);
          }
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
