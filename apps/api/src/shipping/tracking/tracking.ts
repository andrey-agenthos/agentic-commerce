import { createHash, randomUUID } from 'node:crypto';
import {
  ApiError,
  CarrierTrackingPageSchema,
  carrierTrack,
  decodePublicId,
  encodePublicId,
  shippingError,
  type CarrierTrackingResult,
  type ShipmentTrackingEvent,
  type shipmentTrackingAddEvent,
  type shipmentTrackingIngest,
  type shipmentTrackingListEvents,
  type shipmentTrackingRefresh,
} from '@commerce/contracts';
import { and, db, desc, eq, inArray, runCrossEnv, runInScope, schema, sql } from '@commerce/db';
import { emit, environmentOf, invalid, notFound, writeAudit } from '../../attributes/support.js';
import type { OperationContext, OperationHandler } from '../../gateway/handlers.js';
import { presentLabels } from '../labels/present.js';
import type { ShippingDependencies } from '../ports.js';
import { MOVING, TERMINAL, moves, normalizeEvent, type TrackingStatus } from './normalize.js';
import type { TrackingOrders } from './ports.js';

// F17 §8.11 tracking (slice F17.11): carrier events from polling, app pushes and staff are
// normalized, deduplicated (BR-F17-41) and move the label's tracking status, which drives the F18
// fulfillment (BR-F17-42). Polling runs every minute over due labels (§8.11, BR-F17-43).

type LabelRow = schema.ShipmentLabelRow;
type EventRow = schema.ShipmentTrackingEventRow;
type AccountRow = schema.CarrierAccountRow;
type Source = schema.TrackingEventSource;

export const TRACKING_POLL_JOB = 'shipping.tracking_poll';
/** BR-F17-43: polling stops 60 days after the purchase. */
const POLL_HORIZON_MS = 60 * 24 * 3600_000;
/** Adapters take at most 50 numbers a call (§9.8 `track`). */
const POLL_BATCH = 50;
/** Labels polled per environment and tick. */
const POLL_LIMIT = 500;
/** `shipment_tracking.refresh`: once a minute per label. */
const REFRESH_INTERVAL_MS = 60_000;

/** One event to ingest, before normalization. */
export type IncomingEvent = {
  tracking_number: string;
  status?: string | null;
  exception_reason?: string | null;
  raw_status_code?: string | null;
  raw_status_text?: string | null;
  description?: string | null;
  location?: schema.TrackingLocationValue | null;
  occurred_at: string;
  estimated_delivery_on?: string | null;
};

const lbl = (id: string) => encodePublicId('lbl', id);
const ful = (id: string) => encodePublicId('ful', id);
const ord = (id: string) => encodePublicId('ord', id);
const ret = (id: string) => encodePublicId('ret', id);

export function presentEvent(row: EventRow): ShipmentTrackingEvent {
  return {
    label_id: row.shipment_label_id ? lbl(row.shipment_label_id) : null,
    fulfillment_id: row.fulfillment_id ? ful(row.fulfillment_id) : null,
    return_id: row.return_id ? ret(row.return_id) : null,
    order_id: ord(row.order_id),
    carrier: row.carrier,
    tracking_number: row.tracking_number,
    status: row.status,
    exception_reason: row.exception_reason,
    raw_status_code: row.raw_status_code,
    raw_status_text: row.raw_status_text,
    description: row.description,
    location: row.location,
    occurred_at: row.occurred_at.toISOString(),
    received_at: row.received_at.toISOString(),
    source: row.source,
    is_latest: row.is_latest,
    created_by:
      row.created_by_type === null
        ? null
        : {
            type: row.created_by_type,
            id: row.created_by_id,
          },
  };
}

const dedupeHash = (carrier: string, number: string, code: string, occurredAt: Date) =>
  createHash('sha256')
    .update(`${carrier}\u0000${number}\u0000${code}\u0000${occurredAt.toISOString()}`)
    .digest('hex');

/** The parcel tracking numbers of a label (the master number when it has none). */
function parcelNumbers(label: LabelRow): string[] {
  const numbers = new Set<string>();
  for (const parcel of label.parcels) {
    if (parcel.tracking_number) numbers.add(parcel.tracking_number);
  }
  if (numbers.size === 0 && label.tracking_number) numbers.add(label.tracking_number);
  return [...numbers];
}

/** What a tracked shipment is: a label, or a fulfillment with a manual tracking number. */
type Target =
  | { kind: 'label'; label: LabelRow }
  | {
      kind: 'fulfillment';
      fulfillmentId: string;
      orderId: string;
      carrier: string;
      status: TrackingStatus | null;
      at: Date | null;
    };

export type IngestOutcome = { ingested: EventRow[]; duplicates: number };

export function trackingService(deps: ShippingDependencies, orders: TrackingOrders) {
  const refreshedAt = new Map<string, number>();

  /** Moves the F18 fulfillment for a status change (BR-F17-42). */
  async function driveFulfillment(
    fulfillmentId: string,
    status: TrackingStatus,
    event: EventRow,
    deliveredAt: Date | null,
    context: OperationContext,
  ): Promise<void> {
    const fulfillment = await orders.load(fulfillmentId, context);
    if (!fulfillment) return;
    if (MOVING.has(status) && fulfillment.status === 'fulfilled' && status !== 'delivered') {
      await orders.markShipped(fulfillmentId, event.occurred_at, context);
    }
    if (
      deliveredAt !== null &&
      ['fulfilled', 'shipped', 'ready_for_pickup'].includes(fulfillment.status)
    ) {
      await orders.markDelivered(fulfillmentId, deliveredAt, context);
    }
    if (status === 'exception') {
      await orders.record(
        fulfillmentId,
        'shipment_exception',
        { reason: event.exception_reason ?? 'other', tracking_number: event.tracking_number },
        context,
      );
    }
    if (status === 'returned') {
      await orders.record(
        fulfillmentId,
        'shipment_returned_to_sender',
        { tracking_number: event.tracking_number },
        context,
      );
    }
  }

  /** The §10.1 events of a status change. */
  async function emitChange(
    context: OperationContext,
    target: Target,
    event: EventRow,
    previous: TrackingStatus | null,
    estimatedDeliveryOn: string | null,
  ): Promise<void> {
    const label = target.kind === 'label' ? target.label : null;
    const subject = label?.id ?? event.fulfillment_id ?? event.order_id;
    const data = {
      label_id: label ? lbl(label.id) : null,
      fulfillment_id: event.fulfillment_id ? ful(event.fulfillment_id) : null,
      return_id: event.return_id ? ret(event.return_id) : null,
      order_id: ord(event.order_id),
      is_return: label?.is_return ?? false,
      carrier: event.carrier,
      tracking_number: label?.tracking_number ?? event.tracking_number,
      status: event.status,
      previous_status: previous,
      exception_reason: event.exception_reason,
      occurred_at: event.occurred_at.toISOString(),
      location: event.location,
      estimated_delivery_on: estimatedDeliveryOn,
    };
    await emit(context, 'shipment.tracking.updated', subject, data);
    switch (event.status) {
      case 'in_transit':
        if (previous === null || previous === 'label_created') {
          await emit(context, 'shipment.in_transit', subject, data);
        }
        break;
      case 'out_for_delivery':
        await emit(context, 'shipment.out_for_delivery', subject, data);
        break;
      case 'available_for_pickup':
        await emit(context, 'shipment.available_for_pickup', subject, {
          ...data,
          pickup_point:
            label?.pickup_point_provider && label.pickup_point_external_id
              ? {
                  provider: label.pickup_point_provider,
                  external_id: label.pickup_point_external_id,
                  name: null,
                }
              : null,
        });
        break;
      case 'delivered':
        await emit(context, 'shipment.delivered', subject, {
          ...data,
          delivered_at: event.occurred_at.toISOString(),
        });
        break;
      case 'exception':
        await emit(context, 'shipment.exception', subject, data);
        break;
      case 'returned':
        await emit(context, 'shipment.returned', subject, data);
        break;
      case 'label_created':
      case 'cancelled':
        // Announced through `shipment.tracking.updated` only (§10.1).
        break;
    }
  }

  /**
   * §8.11 `ingest`: stores each new event (deduplicated), moves the tracking status when the
   * event is newer or outranks it (BR-F17-41) and drives F18 (BR-F17-42). Runs in the caller's
   * environment scope and transaction.
   */
  async function ingest(
    context: OperationContext,
    initial: Target,
    events: readonly IncomingEvent[],
    source: Source,
  ): Promise<IngestOutcome> {
    const environment = environmentOf(context);
    let target = initial;
    const ingested: EventRow[] = [];
    let duplicates = 0;
    const sorted = [...events].sort(
      (a, b) => new Date(a.occurred_at).getTime() - new Date(b.occurred_at).getTime(),
    );
    for (const incoming of sorted) {
      const label = target.kind === 'label' ? target.label : null;
      const carrier = label?.carrier ?? (target.kind === 'fulfillment' ? target.carrier : '');
      const current = label?.tracking_status ?? (target.kind === 'fulfillment' ? target.status : null);
      const currentAt =
        label?.tracking_status_at ?? (target.kind === 'fulfillment' ? target.at : null);
      const normalized = normalizeEvent(carrier, incoming, current);
      if (!normalized.mapped && incoming.raw_status_code) {
        console.warn(
          `shipping tracking: unknown ${carrier} status "${incoming.raw_status_code}", taken as ${normalized.status}`,
        );
      }
      const occurredAt = new Date(incoming.occurred_at);
      const fulfillmentId = label?.fulfillment_id ?? (target.kind === 'fulfillment' ? target.fulfillmentId : null);
      const orderId = label?.order_id ?? (target.kind === 'fulfillment' ? target.orderId : '');
      const code = incoming.raw_status_code ?? normalized.status;
      const actor = context.principal.actor;
      const [row] = await db
        .insert(schema.shipmentTrackingEvent)
        .values({
          environment_id: environment.id,
          shipment_label_id: label?.id ?? null,
          fulfillment_id: fulfillmentId,
          return_id: label?.return_id ?? null,
          order_id: orderId,
          carrier,
          tracking_number: incoming.tracking_number,
          status: normalized.status,
          exception_reason: normalized.exception_reason,
          raw_status_code: incoming.raw_status_code ?? null,
          raw_status_text: incoming.raw_status_text ?? null,
          description: incoming.description ?? null,
          location: incoming.location ?? null,
          occurred_at: occurredAt,
          source,
          dedupe_hash: dedupeHash(carrier, incoming.tracking_number, code, occurredAt),
          ...(source === 'manual'
            ? { created_by_type: actor.type, created_by_id: actor.id ?? null }
            : {}),
        })
        .onConflictDoNothing()
        .returning();
      if (!row) {
        duplicates += 1;
        continue;
      }
      ingested.push(row);

      // Multi-parcel (§8.11): delivered only once every parcel is delivered.
      let status = normalized.status;
      if (status === 'delivered' && label) {
        const numbers = parcelNumbers(label);
        if (numbers.length > 1) {
          const delivered = await db
            .selectDistinct({ number: schema.shipmentTrackingEvent.tracking_number })
            .from(schema.shipmentTrackingEvent)
            .where(
              and(
                eq(schema.shipmentTrackingEvent.shipment_label_id, label.id),
                eq(schema.shipmentTrackingEvent.status, 'delivered'),
              ),
            );
          const done = new Set(delivered.map((entry) => entry.number));
          if (!numbers.every((number) => done.has(number))) status = 'in_transit';
        }
      }
      if (!moves({ status: current, at: currentAt }, { status, at: occurredAt })) continue;
      if (status === current && status !== 'exception') {
        // Same status, newer scan: keep the label's time current, nothing to announce.
        if (label) {
          const [updated] = await db
            .update(schema.shipmentLabel)
            .set({ tracking_status_at: occurredAt, updated_at: new Date() })
            .where(eq(schema.shipmentLabel.id, label.id))
            .returning();
          target = { kind: 'label', label: updated as LabelRow };
        }
        continue;
      }

      // The new latest event of the shipment.
      await db
        .update(schema.shipmentTrackingEvent)
        .set({ is_latest: false })
        .where(
          and(
            label
              ? eq(schema.shipmentTrackingEvent.shipment_label_id, label.id)
              : eq(schema.shipmentTrackingEvent.fulfillment_id, fulfillmentId ?? ''),
            eq(schema.shipmentTrackingEvent.is_latest, true),
          ),
        );
      const [latest] = await db
        .update(schema.shipmentTrackingEvent)
        .set({ is_latest: true })
        .where(eq(schema.shipmentTrackingEvent.id, row.id))
        .returning();
      const event = { ...(latest as EventRow), status };
      const deliveredAt = status === 'delivered' ? occurredAt : null;
      const estimated = incoming.estimated_delivery_on ?? label?.estimated_delivery_on ?? null;
      if (label) {
        const terminal = TERMINAL.has(status);
        const [updated] = await db
          .update(schema.shipmentLabel)
          .set({
            tracking_status: status,
            tracking_status_at: occurredAt,
            ...(deliveredAt ? { delivered_at: deliveredAt } : {}),
            ...(incoming.estimated_delivery_on
              ? { estimated_delivery_on: incoming.estimated_delivery_on }
              : {}),
            ...(terminal ? { tracking_stopped_at: new Date(), next_poll_at: null } : {}),
            version: sql`${schema.shipmentLabel.version} + 1`,
            updated_at: new Date(),
          })
          .where(eq(schema.shipmentLabel.id, label.id))
          .returning();
        target = { kind: 'label', label: updated as LabelRow };
      } else if (target.kind === 'fulfillment') {
        target = { ...target, status, at: occurredAt };
      }
      await emitChange(context, target, event, current, estimated);
      if (fulfillmentId !== null && !(label?.is_return ?? false)) {
        await driveFulfillment(fulfillmentId, status, event, deliveredAt, context);
      }
      // Return labels (BR-F17-42: `return.mark_in_transit`, `return.mark_arrived`) wait for
      // F18 returns (F18.11); their events are stored and announced only.
    }
    return { ingested, duplicates };
  }

  async function loadLabel(id: string, lock = false): Promise<LabelRow> {
    const uuid = decodePublicId('lbl', id);
    if (!uuid) throw notFound('label_id');
    const query = db
      .select()
      .from(schema.shipmentLabel)
      .where(eq(schema.shipmentLabel.id, uuid))
      .limit(1);
    const [row] = lock ? await query.for('update') : await query;
    if (!row) throw notFound('label_id');
    return row;
  }

  async function loadAccount(id: string): Promise<AccountRow | null> {
    const [row] = await db
      .select()
      .from(schema.carrierAccount)
      .where(eq(schema.carrierAccount.id, id))
      .limit(1);
    return row ?? null;
  }

  /** The tracking events of one carrier answer for the labels whose numbers it names. */
  async function ingestResults(
    context: OperationContext,
    labels: readonly LabelRow[],
    results: readonly CarrierTrackingResult[],
    source: Source,
  ): Promise<IngestOutcome & { unmatched: number }> {
    const byNumber = new Map<string, LabelRow>();
    for (const label of labels) {
      for (const number of parcelNumbers(label)) byNumber.set(number, label);
    }
    const out: IngestOutcome & { unmatched: number } = { ingested: [], duplicates: 0, unmatched: 0 };
    const grouped = new Map<string, IncomingEvent[]>();
    for (const result of results) {
      const label = byNumber.get(result.tracking_number);
      if (!label) {
        out.unmatched += result.events.length;
        continue;
      }
      const list = grouped.get(label.id) ?? [];
      for (const event of result.events) {
        list.push({
          tracking_number: result.tracking_number,
          status: event.status ?? null,
          exception_reason: event.exception_reason ?? null,
          raw_status_code: event.carrier_status_code ?? null,
          raw_status_text: event.carrier_status_text ?? null,
          description: event.description ?? null,
          location: (event.location ?? null) as schema.TrackingLocationValue | null,
          occurred_at: event.occurred_at,
          estimated_delivery_on: result.estimated_delivery ?? null,
        });
      }
      grouped.set(label.id, list);
    }
    for (const [labelId, events] of grouped) {
      const [label] = await db
        .select()
        .from(schema.shipmentLabel)
        .where(eq(schema.shipmentLabel.id, labelId))
        .for('update');
      if (!label) continue;
      const outcome = await ingest(context, { kind: 'label', label }, events, source);
      out.ingested.push(...outcome.ingested);
      out.duplicates += outcome.duplicates;
    }
    return out;
  }

  /** Asks the carrier for the tracking of these labels (one account, ≤ 50 numbers). */
  async function poll(
    context: OperationContext,
    account: AccountRow,
    labels: readonly LabelRow[],
  ): Promise<{ ok: true; results: CarrierTrackingResult[] } | { ok: false; error: string }> {
    const numbers = [...new Set(labels.flatMap(parcelNumbers))].slice(0, POLL_BATCH);
    const answer = await deps.carriers.call(
      account,
      'poll_tracking',
      { tracking_numbers: numbers },
      context,
      { appPoint: carrierTrack, background: true, failOpen: true },
    );
    if (!answer.ok) return { ok: false, error: answer.error.code };
    const parsed = CarrierTrackingPageSchema.safeParse(answer.output);
    if (!parsed.success) return { ok: false, error: 'INVALID_RESPONSE' };
    return { ok: true, results: parsed.data.results };
  }

  /** Next poll time after a poll (BR-F17-43 stops after 60 days). */
  function nextPoll(label: LabelRow, account: AccountRow, now: Date): Date | null {
    const purchased = label.purchased_at ?? label.created_at;
    if (now.getTime() - purchased.getTime() >= POLL_HORIZON_MS) return null;
    return new Date(now.getTime() + account.tracking_poll_interval_minutes * 60_000);
  }

  /** Polls the due labels of the environment in scope, per account in batches of 50. */
  async function pollEnvironment(context: OperationContext, now: Date): Promise<number> {
    const due = await db
      .select()
      .from(schema.shipmentLabel)
      .where(
        and(
          eq(schema.shipmentLabel.status, 'purchased'),
          sql`${schema.shipmentLabel.tracking_stopped_at} is null`,
          sql`${schema.shipmentLabel.next_poll_at} <= ${now.toISOString()}::timestamptz`,
        ),
      )
      .orderBy(schema.shipmentLabel.next_poll_at)
      .limit(POLL_LIMIT);
    const byAccount = new Map<string, LabelRow[]>();
    for (const label of due) {
      const list = byAccount.get(label.carrier_account_id) ?? [];
      list.push(label);
      byAccount.set(label.carrier_account_id, list);
    }
    let ingested = 0;
    for (const [accountId, labels] of byAccount) {
      const account = await loadAccount(accountId);
      for (let index = 0; index < labels.length; index += POLL_BATCH) {
        const batch = labels.slice(index, index + POLL_BATCH);
        try {
          await db.transaction(async () => {
            if (account && account.capabilities.tracking_poll) {
              const answer = await poll(context, account, batch);
              if (answer.ok) {
                const outcome = await ingestResults(context, batch, answer.results, 'poll');
                ingested += outcome.ingested.length;
              }
            }
            // The next poll (or none: no account, no polling, past the horizon). Terminal
            // labels were stopped by `ingest`.
            for (const label of batch) {
              const next =
                account && account.capabilities.tracking_poll ? nextPoll(label, account, now) : null;
              await db
                .update(schema.shipmentLabel)
                .set({
                  next_poll_at: next,
                  ...(next === null ? { tracking_stopped_at: now } : {}),
                })
                .where(
                  and(
                    eq(schema.shipmentLabel.id, label.id),
                    sql`${schema.shipmentLabel.tracking_stopped_at} is null`,
                  ),
                );
            }
          });
        } catch (error) {
          console.error(`${TRACKING_POLL_JOB}: account ${accountId}`, error);
        }
      }
    }
    return ingested;
  }

  /** One run of the poll job: every environment with labels due. */
  async function tick(now: Date = deps.now()): Promise<number> {
    const environments = await runCrossEnv('shipment_tracking_poll', async () => {
      const found = await db.execute<{
        id: string;
        organization_id: string;
        store_id: string;
        type: string;
      }>(sql`
        select e.id, e.organization_id, e.store_id, e.type from environment e
        where exists (select 1 from shipment_label l where l.environment_id = e.id
          and l.status = 'purchased' and l.tracking_stopped_at is null
          and l.next_poll_at <= ${now.toISOString()}::timestamptz)
        limit 500`);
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
        () => pollEnvironment(jobContext(environment), now),
      );
    }
    return total;
  }

  // -------------------------------------------------------------------------------------------
  // Operations (§9.6)

  const listEvents: OperationHandler<typeof shipmentTrackingListEvents> = async (input) => {
    const given = [input.label_id, input.fulfillment_id, input.order_id].filter(
      (value) => value !== undefined,
    );
    if (given.length !== 1) {
      throw invalid('label_id', 'exactly_one_of', {
        fields: ['label_id', 'fulfillment_id', 'order_id'],
      });
    }
    const t = schema.shipmentTrackingEvent;
    let where;
    if (input.label_id !== undefined) {
      const uuid = decodePublicId('lbl', input.label_id);
      if (!uuid) throw notFound('label_id');
      where = eq(t.shipment_label_id, uuid);
    } else if (input.fulfillment_id !== undefined) {
      const uuid = decodePublicId('ful', input.fulfillment_id);
      if (!uuid) throw notFound('fulfillment_id');
      where = eq(t.fulfillment_id, uuid);
    } else {
      const uuid = decodePublicId('ord', input.order_id as string);
      if (!uuid) throw notFound('order_id');
      where = eq(t.order_id, uuid);
    }
    const rows = await db
      .select()
      .from(t)
      .where(where)
      .orderBy(desc(t.occurred_at), desc(t.id))
      .limit(input.limit ?? 200);
    return { events: rows.map(presentEvent) };
  };

  const addEvent: OperationHandler<typeof shipmentTrackingAddEvent> = async (input, context) => {
    if ((input.label_id === undefined) === (input.fulfillment_id === undefined)) {
      throw invalid('label_id', 'exactly_one_of', { fields: ['label_id', 'fulfillment_id'] });
    }
    if (input.exception_reason !== undefined && input.status !== 'exception') {
      throw invalid('exception_reason', 'only_with_exception');
    }
    let target: Target;
    let trackingNumber: string;
    if (input.label_id !== undefined) {
      const label = await loadLabel(input.label_id, true);
      if (label.status !== 'purchased' || label.tracking_number === null) {
        throw new ApiError({
          code: 'STATE_TRANSITION',
          field: 'label_id',
          details: { from: label.status, to: 'tracked' },
        });
      }
      target = { kind: 'label', label };
      trackingNumber = label.tracking_number;
    } else {
      const uuid = decodePublicId('ful', input.fulfillment_id as string);
      if (!uuid) throw notFound('fulfillment_id');
      const fulfillment = await orders.load(uuid, context);
      if (!fulfillment) throw notFound('fulfillment_id');
      const [last] = await db
        .select()
        .from(schema.shipmentTrackingEvent)
        .where(
          and(
            eq(schema.shipmentTrackingEvent.fulfillment_id, uuid),
            eq(schema.shipmentTrackingEvent.is_latest, true),
          ),
        )
        .limit(1);
      target = {
        kind: 'fulfillment',
        fulfillmentId: uuid,
        orderId: fulfillment.orderUuid,
        carrier: fulfillment.carrier ?? 'manual',
        status: last?.status ?? null,
        at: last?.occurred_at ?? null,
      };
      trackingNumber = `manual:${input.fulfillment_id as string}`;
    }
    const outcome = await ingest(
      context,
      target,
      [
        {
          tracking_number: trackingNumber,
          status: input.status,
          exception_reason: input.exception_reason ?? null,
          raw_status_code: `manual:${randomUUID()}`,
          description: input.description ?? null,
          location: (input.location ?? null) as schema.TrackingLocationValue | null,
          occurred_at: input.occurred_at,
        },
      ],
      'manual',
    );
    const row = outcome.ingested[0];
    if (!row) throw new ApiError({ code: 'CONFLICT' });
    const [fresh] = await db
      .select()
      .from(schema.shipmentTrackingEvent)
      .where(eq(schema.shipmentTrackingEvent.id, row.id));
    await writeAudit(deps.audit, context, {
      operation: 'shipment_tracking.add_event',
      action: 'create',
      resource: {
        type: 'shipment_tracking_event',
        id: row.id,
        display: `${row.status} ${row.tracking_number}`,
      },
      after: { status: row.status, exception_reason: row.exception_reason },
      context: {
        ...(row.shipment_label_id ? { label_id: lbl(row.shipment_label_id) } : {}),
        ...(row.fulfillment_id ? { fulfillment_id: ful(row.fulfillment_id) } : {}),
      },
    });
    return presentEvent(fresh ?? row);
  };

  const refresh: OperationHandler<typeof shipmentTrackingRefresh> = async (input, context) => {
    const label = await loadLabel(input.label_id, true);
    if (label.status !== 'purchased' || label.tracking_number === null) {
      throw new ApiError({
        code: 'STATE_TRANSITION',
        field: 'label_id',
        details: { from: label.status, to: 'tracked' },
      });
    }
    const account = await loadAccount(label.carrier_account_id);
    if (!account || !account.capabilities.tracking_poll) {
      throw shippingError('CAPABILITY_NOT_SUPPORTED', 'label_id', { capability: 'tracking_poll' });
    }
    const nowMs = deps.now().getTime();
    const last = refreshedAt.get(label.id);
    if (last !== undefined && nowMs - last < REFRESH_INTERVAL_MS) {
      throw new ApiError({
        code: 'RATE_LIMITED',
        details: { retry_after_seconds: Math.ceil((REFRESH_INTERVAL_MS - (nowMs - last)) / 1000) },
      });
    }
    refreshedAt.set(label.id, nowMs);
    const answer = await poll(context, account, [label]);
    if (!answer.ok) {
      throw shippingError('CARRIER_UNAVAILABLE', 'label_id', { reason: answer.error });
    }
    const outcome = await ingestResults(context, [label], answer.results, 'poll');
    const [fresh] = await db
      .select()
      .from(schema.shipmentLabel)
      .where(eq(schema.shipmentLabel.id, label.id));
    const [presented] = await presentLabels([fresh ?? label]);
    return {
      label: presented as NonNullable<typeof presented>,
      ingested: outcome.ingested.length,
      events: outcome.ingested.map(presentEvent),
    };
  };

  const ingestHandler: OperationHandler<typeof shipmentTrackingIngest> = async (
    input,
    context,
  ) => {
    const accountId = decodePublicId('cra', input.carrier_account_id);
    if (!accountId) throw notFound('carrier_account_id');
    const account = await loadAccount(accountId);
    if (!account) throw notFound('carrier_account_id');
    const numbers = [...new Set(input.events.map((event) => event.tracking_number))];
    const labels = await db
      .select()
      .from(schema.shipmentLabel)
      .where(
        and(
          eq(schema.shipmentLabel.carrier_account_id, account.id),
          inArray(schema.shipmentLabel.status, ['purchased', 'void_requested', 'void_failed']),
          sql`(${schema.shipmentLabel.tracking_number} in ${numbers} or exists (
            select 1 from jsonb_array_elements(${schema.shipmentLabel.parcels}) p
            where p->>'tracking_number' in ${numbers}))`,
        ),
      );
    const results: CarrierTrackingResult[] = numbers.map((number) => ({
      tracking_number: number,
      events: input.events
        .filter((event) => event.tracking_number === number)
        .map((event) => ({
          status: event.status,
          exception_reason: event.exception_reason ?? null,
          carrier_status_code: event.raw_status_code ?? null,
          carrier_status_text: event.raw_status_text ?? null,
          description: event.description ?? null,
          location: (event.location ?? null) as schema.TrackingLocationValue | null,
          occurred_at: event.occurred_at,
        })),
      estimated_delivery:
        input.events.find((event) => event.tracking_number === number && event.estimated_delivery_on)
          ?.estimated_delivery_on ?? null,
    }));
    const outcome = await ingestResults(context, labels, results, 'app');
    return {
      ingested: outcome.ingested.length,
      duplicates: outcome.duplicates,
      unmatched: outcome.unmatched,
    };
  };

  return {
    ingest,
    tick,
    handlers: { listEvents, addEvent, refresh, ingest: ingestHandler },
  };
}

/** The system context of the poll job in one environment. */
function jobContext(environment: {
  id: string;
  organization_id: string;
  store_id: string;
  type: string;
}): OperationContext {
  return {
    requestId: `req_${randomUUID()}`,
    operation: TRACKING_POLL_JOB,
    inputHash: '',
    principal: {
      actor: { type: 'system', id: null },
      organizationId: environment.organization_id,
      environmentId: environment.id,
      environmentAccess: 'all',
      permissions: new Set<string>(),
    },
    scope: {
      kind: 'environment',
      organizationId: environment.organization_id,
      environmentId: environment.id,
    },
    environment: {
      id: environment.id,
      organizationId: environment.organization_id,
      storeId: environment.store_id,
      kind: environment.type,
      status: 'active',
    },
    apiVersion: '',
    request: { ip: null, userAgent: null },
    response: { headers: {} },
  } as unknown as OperationContext;
}
