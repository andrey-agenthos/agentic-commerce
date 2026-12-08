import { randomUUID, timingSafeEqual } from 'node:crypto';
import { decodePublicId } from '@commerce/contracts';
import { db, eq, newId, runCrossEnv, runInScope, schema, sql } from '@commerce/db';
import type { FastifyInstance } from 'fastify';
import type { EventContext } from '../attributes/support.js';
import type { NormalizedPaymentEvent } from '../integrations/payment-contract.js';
import { parseAmount } from './money.js';
import type { PaymentsDependencies } from './ports.js';
import { emitPayment, pgcId, type GatewayRow } from './support.js';
import type { NewEvent, PaymentLedger, TransactionRow } from './transactions.js';

// F16 §8.11 PSP webhooks of connector gateways (slice F16.4): the endpoint
// `POST /payments/webhooks/{pgc}/{token}` (signature check through the connector, idempotent
// inbox `payment_webhook_receipt`), receipt processing onto the ledger, the inbox job that retries
// deferred and failed receipts, and the status poll of unresolved requests (§8.11 "Polling").
// The endpoint is an infrastructure route like the media host: PSPs call it, it is not an operation.

export const PAYMENT_WEBHOOK_PATH = '/payments/webhooks/:gateway/:token';
export const PAYMENTS_WEBHOOK_INBOX_JOB = 'payments.webhook_inbox';
export const PAYMENTS_STATUS_POLL_JOB = 'payments.status_poll';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** §8.11: deferred receipts (transaction not found yet) retry 1, 5, 15, 60 min, then hourly up to 24 h. */
const DEFERRED_DELAYS_MIN = [1, 5, 15, 60];
/** §8.11: failed receipts back off 1, 5, 30, 120, 600 min (×5), then wait for staff. */
const FAILED_DELAYS_MIN = [1, 5, 30, 120, 600];
/** §8.11: polls of an unresolved request 1, 5, 15, 60 min after it, then every 6 h up to 7 days. */
const POLL_OFFSETS_MIN = [1, 5, 15, 60];
const POLL_EVERY_MS = 6 * HOUR;
const POLL_UNTIL_MS = 7 * 24 * HOUR;
/** §8.11: an unresolved request flags the transaction after 24 h. */
const ATTENTION_AFTER_MS = 24 * HOUR;
const VERIFICATION_EVENT_EVERY_MS = MINUTE;

const REQUEST_OF: Record<string, NewEvent['type']> = {
  authorization: 'authorization_request',
  charge: 'charge_request',
  refund: 'refund_request',
  cancel: 'cancel_request',
};
const FAILURE_CODES = new Set([
  'declined',
  'insufficient_funds',
  'expired_instrument',
  'invalid_instrument',
  'authentication_required',
  'authentication_failed',
  'fraud_suspected',
  'risk_blocked',
  'limit_exceeded',
  'canceled_by_customer',
  'timeout',
  'processing_error',
  'provider_unavailable',
  'other',
]);

type Scope = { environmentId: string; organizationId: string };
type Sealed = { raw_body_base64: string; event: NormalizedPaymentEvent };

export const systemContext = (): EventContext => ({
  requestId: `req_${randomUUID()}`,
  principal: { actor: { type: 'system', id: null } },
});

export type WebhookAnswer = { status: 200 | 401 | 404; receipts: string[] };

export class PaymentWebhooks {
  readonly #verificationEvents = new Map<string, { at: number; count: number }>();

  constructor(
    private readonly deps: PaymentsDependencies,
    private readonly ledger: PaymentLedger,
  ) {}

  private get vault() {
    return this.deps.vault;
  }

  // -------------------------------------------------------------------------------------------
  // The endpoint (§8.11)

  async receive(request: {
    gateway: string;
    token: string;
    headers: Record<string, string>;
    rawBody: Buffer;
    ip: string | null;
  }): Promise<WebhookAnswer> {
    const notFound: WebhookAnswer = { status: 404, receipts: [] };
    let id: string;
    try {
      id = decodePublicId('pgc', request.gateway) as string;
    } catch {
      return notFound;
    }
    if (typeof id !== 'string') return notFound;
    const found = await runCrossEnv('payment_webhook_lookup', async () => {
      const rows = await db.execute<{
        environment_id: string;
        organization_id: string;
        token: string | null;
        kind: string;
      }>(sql`select g.environment_id, e.organization_id, g.webhook_endpoint_token as token, g.kind
        from payment_gateway_config g join environment e on e.id = g.environment_id
        where g.id = ${id} and g.deleted_at is null`);
      return rows.rows[0];
    });
    if (!found?.token || found.kind !== 'connector' || !sameToken(found.token, request.token)) {
      return notFound;
    }
    const scope = { environmentId: found.environment_id, organizationId: found.organization_id };
    const accepted = await runInScope({ kind: 'environment', ...scope }, async () => {
      const [gateway] = await db
        .select()
        .from(schema.paymentGatewayConfig)
        .where(eq(schema.paymentGatewayConfig.id, id))
        .limit(1);
      if (!gateway?.integration_connection_id) return undefined;
      const body = {
        headers: request.headers,
        raw_body_base64: request.rawBody.toString('base64'),
      };
      const verified = await this.deps.connectors.invoke(
        gateway.integration_connection_id,
        'verify_webhook',
        body,
        { requestId: `req_${randomUUID()}` },
      );
      const valid = verified.ok && (verified.output as { valid?: unknown } | null)?.valid === true;
      if (!valid) {
        await this.verificationFailed(gateway, request.ip);
        return undefined;
      }
      const parsed = await this.deps.connectors.invoke(
        gateway.integration_connection_id,
        'parse_webhook',
        body,
      );
      const events = parsed.ok
        ? ((parsed.output as { events?: NormalizedPaymentEvent[] }).events ?? [])
        : [];
      const receipts: string[] = [];
      for (const event of events) {
        const inserted = await db.execute<{ id: string }>(sql`insert into payment_webhook_receipt
            (id, environment_id, gateway_config_id, psp_event_id, psp_event_type, signature_valid,
             status, payload_enc)
          values (${newId()}, ${scope.environmentId}, ${gateway.id}, ${event.id},
            ${(event.raw_type ?? event.type).slice(0, 128)}, true, 'received',
            ${this.vault.seal(JSON.stringify({ raw_body_base64: body.raw_body_base64, event }))})
          on conflict (environment_id, gateway_config_id, psp_event_id) do nothing
          returning id`);
        const row = inserted.rows[0];
        if (row) receipts.push(row.id);
      }
      return receipts;
    });
    if (!accepted) return { status: 401, receipts: [] };
    // §8.11 answers within 2 s; processing a receipt is short, the inbox job retries the rest.
    for (const receipt of accepted) await this.process(scope, receipt);
    return { status: 200, receipts: accepted };
  }

  /** `payment.webhook.verification_failed`, at most once a minute per gateway (§10.1). */
  private async verificationFailed(gateway: GatewayRow, ip: string | null): Promise<void> {
    const now = this.deps.now().getTime();
    const last = this.#verificationEvents.get(gateway.id);
    if (last && now - last.at < VERIFICATION_EVENT_EVERY_MS) {
      last.count += 1;
      return;
    }
    this.#verificationEvents.set(gateway.id, { at: now, count: 1 });
    await emitPayment(systemContext(), 'payment.webhook.verification_failed', gateway.id, {
      gateway_id: pgcId(gateway.id),
      ip,
      count: (last?.count ?? 0) + 1,
    });
  }

  // -------------------------------------------------------------------------------------------
  // Receipt processing

  /** Processes one receipt in its environment; an error marks it failed with backoff. */
  async process(scope: Scope, receiptId: string): Promise<void> {
    try {
      await runInScope({ kind: 'environment', ...scope }, () => this.processInScope(receiptId));
    } catch (error) {
      const message = (error instanceof Error ? error.message : String(error)).slice(0, 1000);
      await runInScope({ kind: 'environment', ...scope }, async () => {
        const [row] = await db
          .select()
          .from(schema.paymentWebhookReceipt)
          .where(eq(schema.paymentWebhookReceipt.id, receiptId));
        if (!row) return;
        const delay = FAILED_DELAYS_MIN[row.attempts];
        await db
          .update(schema.paymentWebhookReceipt)
          .set({
            status: 'failed',
            attempts: row.attempts + 1,
            error: message,
            next_attempt_at:
              delay === undefined ? null : new Date(this.deps.now().getTime() + delay * MINUTE),
          })
          .where(eq(schema.paymentWebhookReceipt.id, receiptId));
      });
    }
  }

  private async processInScope(receiptId: string): Promise<void> {
    const locked = await db.execute<{ id: string }>(sql`select id from payment_webhook_receipt
      where id = ${receiptId} and status in ('received', 'deferred', 'failed')
      for update skip locked`);
    if (locked.rows.length === 0) return;
    const [receipt] = await db
      .select()
      .from(schema.paymentWebhookReceipt)
      .where(eq(schema.paymentWebhookReceipt.id, receiptId));
    if (!receipt?.payload_enc) return;
    const { event } = JSON.parse(this.vault.open(receipt.payload_enc)) as Sealed;
    const transaction = await this.transactionOf(receipt.gateway_config_id, event);
    const now = this.deps.now();
    if (!transaction) {
      // §8.11: the transaction may not be recorded yet (webhook faster than the API answer).
      const age = now.getTime() - receipt.received_at.getTime();
      const delay = DEFERRED_DELAYS_MIN[receipt.attempts] ?? 60;
      const expired = age >= 24 * HOUR;
      await db
        .update(schema.paymentWebhookReceipt)
        .set({
          status: expired ? 'ignored' : 'deferred',
          attempts: receipt.attempts + 1,
          next_attempt_at: expired ? null : new Date(now.getTime() + delay * MINUTE),
          error: expired ? 'transaction_not_found' : null,
        })
        .where(eq(schema.paymentWebhookReceipt.id, receipt.id));
      return;
    }
    await this.apply(systemContext(), transaction, event, 'psp_webhook');
    await db
      .update(schema.paymentWebhookReceipt)
      .set({
        status: 'processed',
        attempts: receipt.attempts + 1,
        processed_at: now,
        next_attempt_at: null,
        error: null,
        related_transaction_id: transaction.id,
      })
      .where(eq(schema.paymentWebhookReceipt.id, receipt.id));
  }

  /** §8.11: the transaction by (gateway, psp_reference), else by our merchant reference. */
  private async transactionOf(
    gatewayId: string,
    event: NormalizedPaymentEvent,
  ): Promise<TransactionRow | undefined> {
    const rows = await db.execute<{ id: string }>(sql`select id from payment_transaction
      where gateway_config_id = ${gatewayId}
        and (${event.psp_reference !== null ? sql`psp_reference = ${event.psp_reference}` : sql`false`}
          or ${event.merchant_reference !== null ? sql`merchant_reference = ${event.merchant_reference}` : sql`false`})
      order by (psp_reference is not distinct from ${event.psp_reference}) desc limit 1`);
    const id = rows.rows[0]?.id;
    return id === undefined ? undefined : this.ledger.load(id, true);
  }

  /** A normalized PSP event onto the ledger (webhook or poll), deduplicated by the ledger. */
  async apply(
    context: EventContext,
    transaction: TransactionRow,
    event: NormalizedPaymentEvent,
    source: 'psp_webhook' | 'poll',
  ): Promise<TransactionRow> {
    if (event.type === 'info') {
      return this.ledger.flagAttention(context, transaction, 'psp_info', {
        message: event.message ?? event.raw_type ?? null,
        flag: false,
      });
    }
    if (event.amount && event.amount.currency !== transaction.currency) {
      return this.ledger.flagAttention(context, transaction, 'amount_mismatch', {
        message: `${event.amount.amount} ${event.amount.currency}`,
      });
    }
    const family = event.type.slice(0, event.type.lastIndexOf('_'));
    const requestType = REQUEST_OF[family];
    const [request] = requestType
      ? await db
          .select()
          .from(schema.paymentTransactionEvent)
          .where(
            sql`${schema.paymentTransactionEvent.transaction_id} = ${transaction.id}
              and ${schema.paymentTransactionEvent.type} = ${requestType}`,
          )
          .orderBy(sql`${schema.paymentTransactionEvent.created_at} desc`)
          .limit(1)
      : [];
    const amount = event.amount
      ? parseAmount(event.amount.amount)
      : request?.amount
        ? parseAmount(request.amount)
        : null;
    const changes: Partial<typeof schema.paymentTransaction.$inferInsert> = {};
    if (event.method_details && Object.keys(transaction.method_details).length === 0) {
      changes.method_details = event.method_details;
    }
    const failure =
      event.failure_code && FAILURE_CODES.has(event.failure_code)
        ? (event.failure_code as NewEvent['failure_code'])
        : event.type.endsWith('_failure')
          ? 'other'
          : null;
    const occurred = event.occurred_at ? new Date(event.occurred_at) : undefined;
    const { transaction: updated } = await this.ledger.append(
      context,
      transaction,
      [
        {
          type: event.type,
          amount,
          psp_reference: event.psp_reference,
          psp_event_id: event.id,
          related_event_id: request?.id ?? null,
          source,
          created_by_type: 'system',
          created_by_id: null,
          message: event.message?.slice(0, 1000) ?? null,
          failure_code: failure,
          ...(occurred && !Number.isNaN(occurred.getTime()) ? { occurred_at: occurred } : {}),
        },
      ],
      changes,
    );
    return updated;
  }

  // -------------------------------------------------------------------------------------------
  // Jobs

  /** The inbox job: receipts due for (re)processing, across environments. */
  async inboxTick(limit = 500): Promise<number> {
    const now = this.deps.now();
    const due = await runCrossEnv('payment_webhook_inbox', async () => {
      const rows = await db.execute<{
        id: string;
        environment_id: string;
        organization_id: string;
      }>(
        sql`select r.id, r.environment_id, e.organization_id
          from payment_webhook_receipt r join environment e on e.id = r.environment_id
          where r.status in ('received', 'deferred', 'failed')
            and (r.next_attempt_at is null or r.next_attempt_at <= ${now})
            and (r.status <> 'failed' or r.next_attempt_at is not null)
          order by r.received_at limit ${limit}`,
      );
      return rows.rows;
    });
    for (const row of due) {
      await this.process(
        { environmentId: row.environment_id, organizationId: row.organization_id },
        row.id,
      );
    }
    return due.length;
  }

  /**
   * The status poll (§8.11 "Polling"): unresolved requests of connector gateways are checked with
   * `get_transaction` on the schedule; any request without a result after 24 h flags the
   * transaction for staff (app gateways too, §8.11 last line).
   */
  async pollTick(limit = 500): Promise<number> {
    const now = this.deps.now();
    const open = await runCrossEnv('payment_status_poll', async () => {
      const rows = await db.execute<{
        id: string;
        environment_id: string;
        organization_id: string;
      }>(
        sql`select t.id, t.environment_id, e.organization_id
          from payment_transaction t join environment e on e.id = t.environment_id
          where t.kind <> 'manual'
            and (t.authorize_pending_amount > 0 or t.charge_pending_amount > 0
              or t.refund_pending_amount > 0 or t.cancel_pending_amount > 0)
            and t.created_at > ${new Date(now.getTime() - POLL_UNTIL_MS - HOUR)}
          order by t.updated_at limit ${limit}`,
      );
      return rows.rows;
    });
    let polled = 0;
    for (const row of open) {
      const scope = { environmentId: row.environment_id, organizationId: row.organization_id };
      polled += await runInScope({ kind: 'environment', ...scope }, () =>
        this.pollOne(row.id, now),
      );
    }
    return polled;
  }

  /**
   * F16.5 authorization expiry warnings: an authorization with an amount left to capture that
   * enters the channel's `authorization_expiry_warning_hours` window gets
   * `info(authorization_expiring)` and `payment.transaction.authorization_expiring`, once.
   */
  async expiryTick(limit = 500): Promise<number> {
    const now = this.deps.now();
    const due = await runCrossEnv('payment_status_poll', async () => {
      const rows = await db.execute<{
        id: string;
        environment_id: string;
        organization_id: string;
      }>(
        sql`select t.id, t.environment_id, e.organization_id
          from payment_transaction t join environment e on e.id = t.environment_id
          left join channel_payment_settings s on s.channel_id = t.channel_id
          where t.authorized_amount > 0 and t.authorization_expires_at is not null
            and t.authorization_expires_at > ${now}
            and t.authorization_expires_at <= ${now}::timestamptz
              + make_interval(hours => coalesce(s.authorization_expiry_warning_hours, 24))
            and not exists (select 1 from payment_transaction_event i
              where i.transaction_id = t.id and i.info_code = 'authorization_expiring')
          limit ${limit}`,
      );
      return rows.rows;
    });
    for (const row of due) {
      const scope = { environmentId: row.environment_id, organizationId: row.organization_id };
      await runInScope({ kind: 'environment', ...scope }, async () => {
        const transaction = await this.ledger.load(row.id, true);
        if (!transaction) return;
        const context = systemContext();
        await this.ledger.flagAttention(context, transaction, 'authorization_expiring', {
          message: transaction.authorization_expires_at?.toISOString() ?? null,
          flag: false,
        });
        await this.ledger.emitTransactionEvent(
          context,
          transaction,
          'payment.transaction.authorization_expiring',
        );
      });
    }
    return due.length;
  }

  private async pollOne(transactionId: string, now: Date): Promise<number> {
    let transaction = await this.ledger.load(transactionId, true);
    if (!transaction) return 0;
    const context = systemContext();
    const requests = await db.execute<{
      id: string;
      type: string;
      created_at: Date;
      polls: string;
    }>(
      sql`select r.id, r.type, r.created_at,
          (select count(*) from payment_transaction_event i where i.transaction_id = r.transaction_id
            and i.related_event_id = r.id and i.info_code = 'status_poll_no_change')::text as polls
        from payment_transaction_event r
        where r.transaction_id = ${transaction.id}
          and r.type in ('authorization_request', 'charge_request', 'refund_request', 'cancel_request')
          and not exists (select 1 from payment_transaction_event x
            where x.transaction_id = r.transaction_id and x.related_event_id = r.id
              and (x.type like '%\_success' or x.type like '%\_failure'))
        order by r.created_at desc`,
    );
    const oldest = requests.rows.at(-1);
    if (!oldest) return 0;
    const gateway = await this.ledger.gatewayOf(transaction);
    let polled = 0;
    const latest = requests.rows[0];
    if (gateway.kind === 'connector' && gateway.integration_connection_id && latest) {
      const created = new Date(latest.created_at).getTime();
      const polls = Number(latest.polls);
      const offset =
        polls < POLL_OFFSETS_MIN.length
          ? (POLL_OFFSETS_MIN[polls] ?? 0) * MINUTE
          : 60 * MINUTE + (polls - POLL_OFFSETS_MIN.length + 1) * POLL_EVERY_MS;
      if (offset <= POLL_UNTIL_MS && now.getTime() >= created + offset) {
        polled = 1;
        const result = await this.deps.connectors.invoke(
          gateway.integration_connection_id,
          'get_transaction',
          {
            transaction_id: transaction.id,
            merchant_reference: transaction.merchant_reference,
            psp_reference: transaction.psp_reference,
          },
          { background: true },
        );
        const family = latest.type.replace('_request', '');
        const events = result.ok
          ? ((result.output as { events?: NormalizedPaymentEvent[] }).events ?? []).filter(
              (event) => event.type.startsWith(`${family}_`),
            )
          : [];
        for (const event of events) {
          transaction = await this.apply(context, transaction, event, 'poll');
        }
        if (events.length === 0) {
          transaction = await this.ledger.flagAttention(
            context,
            transaction,
            'status_poll_no_change',
            { relatedEventId: latest.id, flag: false },
          );
        }
      }
    }
    const stillOpen =
      parseAmount(transaction.authorize_pending_amount) > 0n ||
      parseAmount(transaction.charge_pending_amount) > 0n ||
      parseAmount(transaction.refund_pending_amount) > 0n ||
      parseAmount(transaction.cancel_pending_amount) > 0n;
    if (
      stillOpen &&
      !transaction.attention_required &&
      now.getTime() - new Date(oldest.created_at).getTime() >= ATTENTION_AFTER_MS
    ) {
      await this.ledger.flagAttention(context, transaction, 'request_unresolved', {
        relatedEventId: oldest.id,
      });
    }
    return polled;
  }
}

function sameToken(expected: string, given: string): boolean {
  const a = Buffer.from(expected);
  const b = Buffer.from(given);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Registers the webhook route on Fastify with a raw-body parser of its own (signatures need the bytes). */
export function registerPaymentWebhookRoute(fastify: FastifyInstance, webhooks: PaymentWebhooks) {
  void fastify.register((scope, _options, done) => {
    scope.removeAllContentTypeParsers();
    scope.addContentTypeParser('*', { parseAs: 'buffer' }, (_request, body, next) => {
      next(null, body);
    });
    scope.post<{ Params: { gateway: string; token: string } }>(
      PAYMENT_WEBHOOK_PATH,
      async (request, reply) => {
        const headers: Record<string, string> = {};
        for (const [name, value] of Object.entries(request.headers)) {
          if (typeof value === 'string') headers[name.toLowerCase()] = value;
        }
        const raw = Buffer.isBuffer(request.body) ? request.body : Buffer.alloc(0);
        const answer = await webhooks.receive({
          gateway: request.params.gateway,
          token: request.params.token,
          headers,
          rawBody: raw,
          ip: request.ip,
        });
        return reply.status(answer.status).send({ received: answer.status === 200 });
      },
    );
    done();
  });
}
