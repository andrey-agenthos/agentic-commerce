import {
  ApiError,
  CarrierAdapterLabelSchema,
  CarrierAdapterVoidSchema,
  carrierPurchaseLabel,
  carrierQuoteRates,
  carrierVoidLabel,
  decodePublicId,
  encodePublicId,
  MAX_LABELS_PER_FULFILLMENT,
  resolveList,
  shippingError,
  type CarrierAdapterLabel,
  type LabelParcel,
  type LabelParcelInputValue,
  type LabelQuote,
  type ListSpec,
  type Order,
  type shipmentLabelBulkPurchase,
  type shipmentLabelDownload,
  type shipmentLabelGet,
  type shipmentLabelList,
  type shipmentLabelPurchase,
  type shipmentLabelQuote,
  type shipmentLabelVoid,
} from '@commerce/contracts';
import { db, eq, inArray, schema, sql } from '@commerce/db';
import { type z } from 'zod';
import { predicateToSql, type FilterColumns } from '../../attributes/sql-filter.js';
import { emit, environmentOf, invalid, notFound, writeAudit } from '../../attributes/support.js';
import {
  CommittedFailure,
  type OperationContext,
  type OperationHandler,
} from '../../gateway/handlers.js';
import { buildPage, keysetWhere, orderBy, type SortColumns } from '../../lists/index.js';
import { quotesOf } from '../carriers/rates.js';
import type { CarrierError } from '../carriers/runtime.js';
import { formatDecimal, parseDecimal } from '../money.js';
import { packageHandlers } from '../packages/package.handlers.js';
import type { ShippingDependencies } from '../ports.js';
import type { LabelFiles, LabelFulfillment, LabelOrders } from './ports.js';
import { lblId, presentLabel, presentLabels, purchasedEventData } from './present.js';

// F17 §8.14 label purchase and §9.6 label operations (slice F17.10). A label is bought for an F18
// fulfillment through a carrier account with `labels` (BR-F17-35), idempotent by key (BR-F17-36);
// a purchased label sets the fulfillment's tracking (BR-F17-37) and may mark it shipped; void
// is allowed until the parcel moves (BR-F17-38). F18 is reached only through its operations.

type LabelRow = schema.ShipmentLabelRow;
type AccountRow = schema.CarrierAccountRow;
type PurchaseInput = Parameters<OperationHandler<typeof shipmentLabelPurchase>>[0];

/** BR-F17-35: fulfillments a label can be bought for. */
const LABEL_FULFILLMENT_STATUSES = new Set(['pending', 'fulfilled', 'shipped']);
/** Labels that count as "a label exists" for BR-F17-36. */
const LIVE_LABEL_STATUSES = ['pending', 'purchased', 'void_requested', 'void_failed'] as const;
/** BR-F17-38: void only before the parcel moves. */
const VOIDABLE_TRACKING = new Set([null, 'label_created']);
/** First tracking poll after a purchase without webhooks (§8.14). */
const FIRST_POLL_MS = 2 * 3600_000;

const LIST_SPEC: ListSpec = {
  filters: {
    order_id: ['eq', 'in'],
    fulfillment_id: ['eq', 'in'],
    return_id: ['eq'],
    carrier_account_id: ['eq', 'in'],
    carrier: ['eq', 'in'],
    status: ['eq', 'in'],
    tracking_status: ['eq', 'in'],
    is_return: ['eq'],
  },
  sortable: ['created_at', 'updated_at', 'purchased_at'],
  defaultSort: [{ field: 'created_at', direction: 'desc' }],
};
const SORT_COLUMNS: SortColumns = {
  id: sql`id`,
  created_at: sql`created_at`,
  updated_at: sql`updated_at`,
  purchased_at: sql`purchased_at`,
};
const FILTER_COLUMNS: FilterColumns = {
  id: { expr: sql`id`, type: 'uuid', prefix: 'lbl' },
  created_at: { expr: sql`created_at`, type: 'timestamp' },
  updated_at: { expr: sql`updated_at`, type: 'timestamp' },
  order_id: { expr: sql`order_id`, type: 'uuid', prefix: 'ord' },
  fulfillment_id: { expr: sql`fulfillment_id`, type: 'uuid', prefix: 'ful' },
  return_id: { expr: sql`return_id`, type: 'uuid', prefix: 'ret' },
  carrier_account_id: { expr: sql`carrier_account_id`, type: 'uuid', prefix: 'cra' },
  carrier: { expr: sql`carrier`, type: 'text' },
  status: { expr: sql`status`, type: 'text' },
  tracking_status: { expr: sql`tracking_status`, type: 'text' },
  is_return: { expr: sql`is_return`, type: 'boolean' },
};

const escapeLike = (text: string) => text.replaceAll(/[%_\\]/g, '\\$&');
const units = (value: string) => parseDecimal(value);
const decimal = (value: bigint) => formatDecimal(value, 4);
const asRecord = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
const text = (value: unknown): string | null =>
  typeof value === 'string' && value.length > 0 ? value : null;

/** A carrier refusal of a purchase as the API error of §9.6. */
function purchaseFailure(error: CarrierError): ApiError {
  const details = { carrier_errors: [{ code: error.adapter_code, message: error.message }] };
  if (error.code === 'CARRIER_VALIDATION') {
    return shippingError('CARRIER_VALIDATION', undefined, {
      ...details,
      field_errors: [{ field: null, message: error.message }],
    });
  }
  if (error.code === 'CAPABILITY_NOT_SUPPORTED') {
    return shippingError('CAPABILITY_NOT_SUPPORTED', undefined, details);
  }
  return shippingError('LABEL_PURCHASE_FAILED', undefined, details);
}

export type PurchaseOutcome = { row: LabelRow; failure: ApiError | null };

export function labelHandlers(deps: ShippingDependencies, orders: LabelOrders, files: LabelFiles) {
  const runtime = deps.carriers;
  const packing = packageHandlers(deps);

  async function findLabel(
    environmentId: string,
    reference: string,
    options: { lock?: boolean } = {},
  ): Promise<LabelRow> {
    const id = decodePublicId('lbl', reference);
    if (id === undefined) throw notFound('id');
    const query = db
      .select()
      .from(schema.shipmentLabel)
      .where(sql`${schema.shipmentLabel.id} = ${id} and environment_id = ${environmentId}`)
      .limit(1);
    const [row] = await (options.lock ? query.for('update') : query);
    if (!row) throw notFound('id');
    return row;
  }

  async function findAccount(
    environmentId: string,
    reference: string,
    field = 'carrier_account_id',
  ): Promise<AccountRow> {
    const id = decodePublicId('cra', reference);
    if (id === undefined) throw notFound(field);
    const [row] = await db
      .select()
      .from(schema.carrierAccount)
      .where(sql`${schema.carrierAccount.id} = ${id} and environment_id = ${environmentId}`)
      .limit(1);
    if (!row) throw notFound(field);
    return row;
  }

  /** The fulfillment and its order (through F18 `order.get`), in a status labels allow. */
  async function loadFulfillment(
    reference: string,
    context: OperationContext,
  ): Promise<LabelFulfillment> {
    const id = decodePublicId('ful', reference);
    if (id === undefined) throw notFound('fulfillment_id');
    const view = await orders.load(id, context);
    if (!view) throw notFound('fulfillment_id');
    if (!LABEL_FULFILLMENT_STATUSES.has(view.fulfillment.status)) {
      throw shippingError('FULFILLMENT_STATE_INVALID', 'fulfillment_id', {
        status: view.fulfillment.status,
      });
    }
    return view;
  }

  /** A label account: active, able to buy labels (BR-F17-35). */
  function assertLabelAccount(account: AccountRow): void {
    if (!account.is_active) throw invalid('carrier_account_id', 'account_inactive');
    if (!account.capabilities.labels) {
      throw shippingError('CAPABILITY_NOT_SUPPORTED', 'carrier_account_id', {
        capability: 'labels',
      });
    }
  }

  function serviceOf(account: AccountRow, code: string, field = 'service_code') {
    const service = account.services.find((entry) => entry.code === code && entry.enabled);
    if (!service) throw shippingError('CARRIER_SERVICE_UNKNOWN', field, { service_code: code });
    return service;
  }

  /** The fulfillment's units per order line, with their variants. */
  function fulfillmentUnits(view: LabelFulfillment) {
    const lines = new Map(view.order.lines.map((line) => [line.id, line]));
    return view.fulfillment.lines.map((entry) => ({
      order_line_id: entry.order_line_id,
      quantity: entry.quantity,
      line: lines.get(entry.order_line_id),
    }));
  }

  /** §8.14 `parcels`: the staff's parcels, else the §8.7 packing of the fulfillment's units. */
  async function parcelsFor(
    view: LabelFulfillment,
    given: readonly LabelParcelInputValue[] | undefined,
    context: OperationContext,
  ): Promise<LabelParcel[]> {
    const reference = `#${view.fulfillment.number}`;
    const unitsOf = fulfillmentUnits(view);
    if (given && given.length > 0) {
      const known = new Set(unitsOf.map((entry) => entry.order_line_id));
      return given.map((parcel, index) => {
        for (const [itemIndex, item] of (parcel.items ?? []).entries()) {
          if (!known.has(item.order_line_id)) {
            throw invalid(
              `parcels[${String(index)}].items[${String(itemIndex)}].order_line_id`,
              'not_in_fulfillment',
            );
          }
        }
        return {
          index: index + 1,
          tracking_number: null,
          package_id: parcel.package_id ?? null,
          carrier_package_code: null,
          length_mm: parcel.length_mm ?? null,
          width_mm: parcel.width_mm ?? null,
          height_mm: parcel.height_mm ?? null,
          weight_grams: parcel.weight_grams,
          billable_weight_grams: null,
          reference: parcel.reference ?? `${reference}/${String(index + 1)}`,
          items: parcel.items ?? [],
          label_page: null,
        };
      });
    }
    const lines = unitsOf
      .filter((entry) => entry.line?.variant_id && entry.line.is_shipping_required)
      .map((entry) => ({
        variant_id: entry.line?.variant_id as string,
        quantity: entry.quantity,
      }));
    if (lines.length === 0) throw invalid('parcels', 'required_without_shippable_lines');
    const methodId = view.order.delivery.method?.id ?? null;
    const run = async (method: string | null) =>
      packing.packPreview({ lines, method_id: method }, context);
    let packed;
    try {
      packed = await run(methodId?.startsWith('shm_') ? methodId : null);
    } catch (error) {
      if (!(error instanceof ApiError) || methodId === null) throw error;
      packed = await run(null);
    }
    if (packed.error) {
      throw invalid('parcels', 'item_too_large', { variant_id: packed.error.variant_id });
    }
    // Packed items are by variant; hand them back to the fulfillment's order lines.
    const left = new Map(unitsOf.map((entry) => [entry.order_line_id, entry.quantity]));
    return packed.parcels.map((parcel, index) => {
      const items: { order_line_id: string; quantity: number }[] = [];
      for (const item of parcel.items) {
        let wanted = item.quantity;
        for (const entry of unitsOf) {
          if (wanted === 0) break;
          if (entry.line?.variant_id !== item.variant_id) continue;
          const free = left.get(entry.order_line_id) ?? 0;
          const take = Math.min(free, wanted);
          if (take === 0) continue;
          left.set(entry.order_line_id, free - take);
          wanted -= take;
          items.push({ order_line_id: entry.order_line_id, quantity: take });
        }
      }
      const sides = parcel.outer_mm?.map((side) => Number(side)) ?? null;
      const gross = Number(parcel.gross_weight_grams);
      const volumetric =
        parcel.volumetric_weight_grams === null ? null : Number(parcel.volumetric_weight_grams);
      return {
        index: index + 1,
        tracking_number: null,
        package_id: parcel.package_id,
        carrier_package_code: null,
        length_mm: sides?.[0] ?? null,
        width_mm: sides?.[1] ?? null,
        height_mm: sides?.[2] ?? null,
        weight_grams: Math.max(gross, 1),
        billable_weight_grams: volumetric === null ? null : Math.max(gross, volumetric),
        reference: `${reference}/${String(index + 1)}`,
        items,
        label_page: null,
      };
    });
  }

  /** The order's pickup point (or the staff's override). */
  function pickupPointOf(view: LabelFulfillment, input: PurchaseInput['pickup_point']) {
    const snapshot = asRecord(view.order.delivery.snapshot);
    const provider = input?.provider ?? text(snapshot?.['pickup_point_provider']);
    const externalId = input?.external_id ?? text(snapshot?.['pickup_point_external_id']);
    if (externalId === null) return null;
    const point = asRecord(snapshot?.['pickup_point_snapshot']);
    return {
      provider,
      external_id: externalId,
      address: input ? null : asRecord(point?.['address']),
    };
  }

  /** §8.14 sender, recipient and pickup point of a fulfillment. */
  async function partiesOf(
    view: LabelFulfillment,
    account: AccountRow,
    pickupInput: PurchaseInput['pickup_point'],
  ) {
    const { order, fulfillment } = view;
    let sender: Record<string, unknown> | null = null;
    if (account.sender_address_source === 'custom') {
      sender = account.custom_sender_address;
    } else if (fulfillment.warehouse) {
      const warehouseId = decodePublicId('wh', fulfillment.warehouse.id);
      if (warehouseId !== undefined) {
        const calendars = await deps.inventory.calendars([warehouseId]);
        sender = calendars.get(warehouseId)?.address ?? null;
      }
    }
    if (sender === null) throw invalid('carrier_account_id', 'no_sender_address');
    const pickupPoint = pickupPointOf(view, pickupInput);
    const shipping = order.shipping_address as Record<string, unknown> | null;
    const recipientAddress = pickupPoint?.address
      ? {
          ...pickupPoint.address,
          first_name: shipping?.['first_name'] ?? null,
          last_name: shipping?.['last_name'] ?? null,
          company_name: shipping?.['company_name'] ?? null,
        }
      : shipping;
    if (recipientAddress === null) throw invalid('fulfillment_id', 'no_shipping_address');
    const phone = text(shipping?.['phone']) ?? order.customer_phone;
    return {
      sender,
      recipient: recipientAddress,
      email: order.customer_email,
      phone: phone ?? null,
      pickupPoint,
    };
  }

  /** The value of the fulfillment's units (gross), the declared value of the shipment. */
  function declaredValueOf(view: LabelFulfillment): bigint {
    let total = 0n;
    for (const entry of fulfillmentUnits(view)) {
      if (!entry.line) continue;
      total += units(entry.line.unit_price.gross) * BigInt(entry.quantity);
    }
    return total;
  }

  const parcelRequest = (parcels: readonly LabelParcel[]) =>
    parcels.map((parcel) => ({
      weight_grams: parcel.weight_grams,
      ...(parcel.length_mm !== null ? { length_mm: parcel.length_mm } : {}),
      ...(parcel.width_mm !== null ? { width_mm: parcel.width_mm } : {}),
      ...(parcel.height_mm !== null ? { height_mm: parcel.height_mm } : {}),
      ...(parcel.reference !== null ? { reference: parcel.reference } : {}),
      ...(parcel.package_id !== null ? { template: parcel.package_id } : {}),
    }));

  // -------------------------------------------------------------------------------------------
  // Quote (§9.6 `shipment_label.quote`)

  async function quoteAccount(
    account: AccountRow,
    view: LabelFulfillment,
    parcels: readonly LabelParcel[],
    serviceCodes: readonly string[] | undefined,
    context: OperationContext,
  ): Promise<{ quotes: LabelQuote[] } | { failure: { code: string; message: string } }> {
    const parties = await partiesOf(view, account, undefined).catch((error: unknown) => {
      if (error instanceof ApiError) return null;
      throw error;
    });
    if (parties === null) return { failure: { code: 'INVALID', message: 'no_address' } };
    const enabled = account.services.filter((service) => service.enabled);
    const wanted = serviceCodes?.length
      ? enabled.filter((service) => serviceCodes.includes(service.code))
      : enabled;
    if (wanted.length === 0) return { quotes: [] };
    const declared = {
      amount: decimal(declaredValueOf(view)),
      currency: view.order.currency,
    };
    const request =
      account.app_id === null
        ? {
            ship_from: parties.sender,
            ship_to: parties.recipient,
            ...(parties.pickupPoint ? { pickup_point_id: parties.pickupPoint.external_id } : {}),
            packages: parcelRequest(parcels),
            declared_value: declared,
            services: wanted.map((service) => service.code),
          }
        : {
            carrier_account_id: encodePublicId('cra', account.id),
            mode: account.mode,
            service_codes: wanted.map((service) => service.code),
            origin: parties.sender,
            destination: parties.recipient,
            parcels: parcelRequest(parcels),
            declared_value: declared,
            cod: false,
            ship_date: null,
            currency_hint: view.order.currency,
          };
    const result = await runtime.call(account, 'get_rates', request, context, {
      appPoint: carrierQuoteRates,
      failOpen: true,
    });
    if (!result.ok) return { failure: { code: result.error.code, message: result.error.message } };
    const quotes = quotesOf(account, result.output);
    if (quotes === null) {
      return { failure: { code: 'CARRIER_UNAVAILABLE', message: 'invalid_rates' } };
    }
    const names = new Map(wanted.map((service) => [service.code, service.name]));
    return {
      quotes: quotes
        .filter((quote) => names.has(quote.service_code))
        .map((quote) => ({
          carrier_account: {
            id: encodePublicId('cra', account.id),
            name: account.name,
            carrier: account.carrier,
          },
          service_code: quote.service_code,
          service_name: names.get(quote.service_code) ?? quote.service_code,
          amount: quote.amount,
          currency: quote.currency,
          transit_days_min: quote.transit_days_min ?? null,
          transit_days_max: quote.transit_days_max ?? null,
          estimated_delivery_on: quote.estimated_delivery_on ?? null,
          rate_reference: quote.rate_reference ?? null,
        })),
    };
  }

  /** The carrier account and service of the order's shipping method (§12.8 preselection). */
  async function methodDefaults(
    order: Order,
  ): Promise<{ carrier_account_id: string; service_code: string } | null> {
    const methodRef = order.delivery.method?.id ?? null;
    const methodId = methodRef === null ? undefined : decodePublicId('shm', methodRef);
    if (methodId === undefined) return null;
    const [method] = await db
      .select({
        carrier_account_id: schema.shippingMethod.carrier_account_id,
        carrier_service_code: schema.shippingMethod.carrier_service_code,
      })
      .from(schema.shippingMethod)
      .where(eq(schema.shippingMethod.id, methodId))
      .limit(1);
    if (!method?.carrier_account_id) return null;
    const snapshot = asRecord(order.delivery.snapshot);
    const code = method.carrier_service_code ?? text(snapshot?.['service_code']);
    if (code === null) return null;
    return {
      carrier_account_id: encodePublicId('cra', method.carrier_account_id),
      service_code: code,
    };
  }

  // -------------------------------------------------------------------------------------------
  // Purchase (§8.14)

  async function storeFiles(row: LabelRow, label: CarrierAdapterLabel, context: OperationContext) {
    const documents = [...label.labels]
      .sort((a, b) => a.package_index - b.package_index)
      .map((entry) => entry.document);
    if (documents.length === 0) return null;
    return files.store(
      {
        labelId: row.id,
        format: row.label_format,
        filename: `label-${label.tracking_numbers[0] ?? row.id}.${row.label_format}`,
        documents,
      },
      context,
    );
  }

  async function failLabel(
    row: LabelRow,
    error: CarrierError,
    context: OperationContext,
  ): Promise<PurchaseOutcome> {
    const [failed] = await db
      .update(schema.shipmentLabel)
      .set({
        status: 'failed',
        error_code: error.code,
        error_message: error.message.slice(0, 2000),
        version: sql`${schema.shipmentLabel.version} + 1`,
        updated_at: deps.now(),
      })
      .where(eq(schema.shipmentLabel.id, row.id))
      .returning();
    const out = failed as LabelRow;
    await emit(context, 'shipment.label.failed', out.id, {
      label_id: lblId(out.id),
      order_id: encodePublicId('ord', out.order_id),
      fulfillment_id:
        out.fulfillment_id === null ? null : encodePublicId('ful', out.fulfillment_id),
      error_code: error.code,
      error_message: out.error_message,
    });
    await writeAudit(deps.audit, context, {
      operation: 'shipment_label.purchase',
      action: 'create',
      resource: { type: 'shipment_label', id: out.id, display: out.service_name },
      after: { status: out.status, error_code: out.error_code },
    });
    return { row: out, failure: purchaseFailure(error) };
  }

  /**
   * §8.14 `purchase_label`. A carrier refusal does not throw: the failed label is kept (its
   * caller commits it) and the error is returned with it.
   */
  async function purchase(
    input: PurchaseInput,
    context: OperationContext,
  ): Promise<PurchaseOutcome> {
    const environment = environmentOf(context);
    const fulfillmentId = decodePublicId('ful', input.fulfillment_id);
    if (fulfillmentId === undefined) throw notFound('fulfillment_id');

    // BR-F17-36: a known key answers with its label; a failed one is retried in place.
    let retry: LabelRow | null = null;
    if (input.idempotency_key !== undefined) {
      const [known] = await db
        .select()
        .from(schema.shipmentLabel)
        .where(
          sql`environment_id = ${environment.id} and idempotency_key = ${input.idempotency_key}`,
        )
        .for('update');
      if (known) {
        if (known.fulfillment_id !== fulfillmentId) {
          throw invalid('idempotency_key', 'used_for_another_fulfillment');
        }
        if (known.status !== 'failed') return { row: known, failure: null };
        retry = known;
      }
    }

    const view = await loadFulfillment(input.fulfillment_id, context);
    const account = await findAccount(environment.id, input.carrier_account_id);
    assertLabelAccount(account);
    const service = serviceOf(account, input.service_code);

    const existing = await db.execute<{ id: string; status: string }>(sql`
      select id, status from shipment_label
       where environment_id = ${environment.id} and fulfillment_id = ${fulfillmentId}
       order by created_at`);
    const live = existing.rows.filter((row) =>
      (LIVE_LABEL_STATUSES as readonly string[]).includes(row.status),
    );
    if (retry === null) {
      if (live.length > 0 && input.allow_additional !== true) {
        throw shippingError('LABEL_ALREADY_EXISTS', 'fulfillment_id', {
          label_id: lblId((live[0] as { id: string }).id),
        });
      }
      if (existing.rows.length >= MAX_LABELS_PER_FULFILLMENT) {
        throw invalid('fulfillment_id', 'too_many_labels', { max: MAX_LABELS_PER_FULFILLMENT });
      }
    }

    const format = input.label_format ?? account.default_label_format;
    if (!account.capabilities.label_formats.includes(format)) {
      throw invalid('label_format', 'format_not_supported', {
        supported: account.capabilities.label_formats,
      });
    }
    const size = input.label_size ?? account.default_label_size;
    const parcels = await parcelsFor(view, input.parcels, context);
    if (parcels.length > 1 && !account.capabilities.multi_parcel) {
      throw shippingError('CAPABILITY_NOT_SUPPORTED', 'parcels', { capability: 'multi_parcel' });
    }
    const cod = input.cod_amount !== undefined ? units(input.cod_amount) : 0n;
    if (cod > 0n && !(account.capabilities.cod && service.supports_cod)) {
      throw shippingError('CAPABILITY_NOT_SUPPORTED', 'cod_amount', { capability: 'cod' });
    }
    const insurance = input.insurance_amount !== undefined ? units(input.insurance_amount) : 0n;
    if (insurance > 0n && !(account.capabilities.insurance && service.supports_insurance)) {
      throw shippingError('CAPABILITY_NOT_SUPPORTED', 'insurance_amount', {
        capability: 'insurance',
      });
    }
    const parties = await partiesOf(view, account, input.pickup_point);
    if (service.fulfillment_type === 'pickup_point' && parties.pickupPoint === null) {
      throw shippingError('PICKUP_POINT_REQUIRED', 'pickup_point');
    }
    const declared = declaredValueOf(view);
    const key = input.idempotency_key ?? `${fulfillmentId}:${String(existing.rows.length + 1)}`;
    const reference = input.reference ?? `#${view.fulfillment.number}`;
    const now = deps.now();
    const actor = context.principal.actor;
    const values = {
      fulfillment_id: fulfillmentId,
      order_id: decodePublicId('ord', view.order.id) as string,
      carrier_account_id: account.id,
      carrier: account.carrier,
      service_code: service.code,
      service_name: service.name,
      status: 'pending' as const,
      parcels,
      label_format: format,
      label_size: size,
      pickup_point_provider: parties.pickupPoint?.provider ?? null,
      pickup_point_external_id: parties.pickupPoint?.external_id ?? null,
      sender_address: parties.sender,
      recipient_address: parties.recipient,
      recipient_email: parties.email,
      recipient_phone: parties.phone,
      declared_value_amount: decimal(declared),
      insurance_amount: insurance > 0n ? decimal(insurance) : null,
      cod_amount: cod > 0n ? decimal(cod) : null,
      rate_reference: input.rate_reference ?? null,
      error_code: null,
      error_message: null,
      updated_by_type: actor.type,
      updated_by_id: actor.id,
    };
    let row: LabelRow;
    if (retry) {
      const [updated] = await db
        .update(schema.shipmentLabel)
        .set({
          ...values,
          version: sql`${schema.shipmentLabel.version} + 1`,
          updated_at: now,
        })
        .where(eq(schema.shipmentLabel.id, retry.id))
        .returning();
      row = updated as LabelRow;
    } else {
      const [inserted] = await db
        .insert(schema.shipmentLabel)
        .values({
          ...values,
          idempotency_key: key,
          created_by_type: actor.type,
          created_by_id: actor.id,
        })
        .returning();
      row = inserted as LabelRow;
    }

    const contact = { email: parties.email, phone: parties.phone };
    const money = (value: bigint) => ({ amount: decimal(value), currency: view.order.currency });
    const request =
      account.app_id === null
        ? {
            shipment_ref: { fulfillment_id: view.fulfillment.id, order_number: view.order.number },
            service_code: service.code,
            sender: parties.sender,
            recipient: { ...parties.recipient, ...contact },
            ...(parties.pickupPoint ? { pickup_point_id: parties.pickupPoint.external_id } : {}),
            packages: parcelRequest(parcels),
            ...(cod > 0n ? { cod: money(cod) } : {}),
            ...(insurance > 0n ? { insurance: money(insurance) } : {}),
            ...(input.signature_required ? { signature_required: true } : {}),
            declared_value: money(declared),
            reference_text: reference,
            label_format: format,
            label_size: size,
            ...(input.rate_reference ? { rate_reference: input.rate_reference } : {}),
            idempotency_key: key,
          }
        : {
            carrier_account_id: encodePublicId('cra', account.id),
            mode: account.mode,
            idempotency_key: key,
            service_code: service.code,
            sender: parties.sender,
            recipient: { address: parties.recipient, ...contact },
            pickup_point_id: parties.pickupPoint?.external_id ?? null,
            parcels: parcelRequest(parcels),
            reference,
            declared_value: money(declared),
            insurance_amount: insurance > 0n ? decimal(insurance) : null,
            cod_amount: cod > 0n ? decimal(cod) : null,
            signature_required: input.signature_required ?? false,
            label_format: format,
            label_size: size,
            rate_reference: input.rate_reference ?? null,
          };
    const result = await runtime.call(account, 'purchase_label', request, context, {
      appPoint: carrierPurchaseLabel,
      idempotencyKey: key,
      failOpen: true,
    });
    if (!result.ok) return failLabel(row, result.error, context);
    const parsed = CarrierAdapterLabelSchema.safeParse(result.output);
    if (!parsed.success) {
      return failLabel(
        row,
        {
          code: 'CARRIER_UNAVAILABLE',
          message: 'The carrier answered with an invalid label.',
          adapter_code: 'PROVIDER_ERROR',
        },
        context,
      );
    }
    const label = parsed.data;
    const master = label.tracking_numbers[0] ?? null;
    const assetId = await storeFiles(row, label, context);
    const poll = account.capabilities.tracking_poll && !account.capabilities.tracking_webhook;
    const [purchased] = await db
      .update(schema.shipmentLabel)
      .set({
        status: 'purchased',
        tracking_number: master,
        tracking_url: label.tracking_url ?? null,
        parcels: parcels.map((parcel, index) => ({
          ...parcel,
          tracking_number: label.tracking_numbers[index] ?? master,
          label_page: index + 1,
        })),
        label_asset_id: assetId,
        external_shipment_id: label.carrier_shipment_id,
        cost_amount: label.cost ? decimal(units(label.cost.amount)) : null,
        cost_currency: label.cost?.currency ?? null,
        cost_breakdown: label.cost_breakdown ?? [],
        estimated_delivery_on: label.estimated_delivery ?? null,
        purchased_at: now,
        tracking_status: 'label_created',
        tracking_status_at: now,
        next_poll_at: poll ? new Date(now.getTime() + FIRST_POLL_MS) : null,
        version: sql`${schema.shipmentLabel.version} + 1`,
        updated_at: now,
      })
      .where(eq(schema.shipmentLabel.id, row.id))
      .returning();
    row = purchased as LabelRow;

    // BR-F17-37: tracking onto the fulfillment, then shipped when the channel (or staff) asks.
    if (master !== null) {
      await orders.setTracking(
        view.fulfillment.id,
        {
          tracking_number: master,
          ...(label.tracking_url ? { tracking_url: label.tracking_url } : {}),
          carrier: account.carrier,
          ...(input.notify_customer !== undefined
            ? { notify_customer: input.notify_customer }
            : {}),
        },
        context,
      );
    }
    const markShipped =
      input.mark_as_shipped ??
      (await orders.markShippedOnLabelPurchase(view.order.channel.id, context));
    if (markShipped && view.fulfillment.status === 'fulfilled') {
      await orders.markShipped(
        view.fulfillment.id,
        input.notify_customer !== undefined ? { notify_customer: input.notify_customer } : {},
        context,
      );
    }
    await emit(context, 'shipment.label.purchased', row.id, purchasedEventData(row));
    await writeAudit(deps.audit, context, {
      operation: 'shipment_label.purchase',
      action: 'create',
      resource: { type: 'shipment_label', id: row.id, display: master ?? row.service_name },
      after: {
        status: row.status,
        carrier: row.carrier,
        service_code: row.service_code,
        tracking_number: row.tracking_number,
        cost_amount: row.cost_amount,
        cost_currency: row.cost_currency,
      },
      context: { fulfillment_id: view.fulfillment.id },
    });
    return { row, failure: null };
  }

  const present = async (row: LabelRow) => (await presentLabels([row]))[0] ?? presentLabel(row);

  // -------------------------------------------------------------------------------------------
  // Void (BR-F17-38)

  /** Clears the fulfillment's tracking when it came from this label (another live label's number wins). */
  async function clearTracking(row: LabelRow, context: OperationContext): Promise<void> {
    if (row.fulfillment_id === null || row.tracking_number === null) return;
    const view = await orders.load(row.fulfillment_id, context);
    if (!view || view.fulfillment.status === 'cancelled') return;
    if (view.fulfillment.tracking_number !== row.tracking_number) return;
    const [other] = await db
      .select()
      .from(schema.shipmentLabel)
      .where(
        sql`fulfillment_id = ${row.fulfillment_id} and id <> ${row.id}
          and status = 'purchased' and tracking_number is not null`,
      )
      .orderBy(sql`purchased_at desc`)
      .limit(1);
    await orders.setTracking(
      view.fulfillment.id,
      other
        ? {
            tracking_number: other.tracking_number,
            ...(other.tracking_url ? { tracking_url: other.tracking_url } : {}),
            carrier: other.carrier,
          }
        : { tracking_number: null },
      context,
    );
  }

  return {
    purchase,

    quote: (async (input, context) => {
      const environment = environmentOf(context);
      const view = await loadFulfillment(input.fulfillment_id, context);
      const parcels = await parcelsFor(view, input.parcels, context);
      let accounts: AccountRow[];
      if (input.carrier_account_id) {
        const account = await findAccount(environment.id, input.carrier_account_id);
        assertLabelAccount(account);
        if (!account.capabilities.rates) {
          throw shippingError('CAPABILITY_NOT_SUPPORTED', 'carrier_account_id', {
            capability: 'rates',
          });
        }
        accounts = [account];
      } else {
        accounts = (
          await db
            .select()
            .from(schema.carrierAccount)
            .where(sql`environment_id = ${environment.id} and is_active`)
            .orderBy(schema.carrierAccount.name)
        ).filter((account) => account.capabilities.labels && account.capabilities.rates);
      }
      const quotes: LabelQuote[] = [];
      const failures: { carrier_account_id: string; code: string; message: string }[] = [];
      for (const account of accounts) {
        const answer = await quoteAccount(account, view, parcels, input.service_codes, context);
        if ('failure' in answer) {
          failures.push({
            carrier_account_id: encodePublicId('cra', account.id),
            ...answer.failure,
          });
        } else {
          quotes.push(...answer.quotes);
        }
      }
      quotes.sort((a, b) => Number(a.amount) - Number(b.amount));
      return {
        quotes,
        failures,
        parcels,
        suggested: await methodDefaults(view.order),
        customer_paid: {
          amount: view.order.totals.shipping.gross,
          currency: view.order.currency,
        },
      };
    }) satisfies OperationHandler<typeof shipmentLabelQuote>,

    purchaseHandler: (async (input, context) => {
      const outcome = await purchase(input, context);
      if (outcome.failure) throw new CommittedFailure(outcome.failure);
      return present(outcome.row);
    }) satisfies OperationHandler<typeof shipmentLabelPurchase>,

    bulkPurchase: (async (input, context) => {
      const environment = environmentOf(context);
      const dryRun = input.dry_run === true;
      const items: z.input<(typeof shipmentLabelBulkPurchase)['output']>['items'] = [];
      const totals = new Map<string, bigint>();
      let succeeded = 0;
      let failed = 0;
      const errorOf = (error: ApiError) => {
        const first = error.items[0];
        return {
          code: first?.code ?? 'INTERNAL',
          message: first?.message ?? '',
          details: first?.details ?? null,
        };
      };
      for (const item of input.items) {
        let accountRef = item.carrier_account_id ?? null;
        let serviceCode = item.service_code ?? null;
        try {
          const outcome = await db.transaction(async () => {
            const view = await loadFulfillment(item.fulfillment_id, context);
            if (accountRef === null || serviceCode === null) {
              const defaults = await methodDefaults(view.order);
              if (defaults === null) throw invalid('carrier_account_id', 'no_method_defaults');
              accountRef ??= defaults.carrier_account_id;
              serviceCode ??= defaults.service_code;
            }
            if (dryRun) {
              const account = await findAccount(environment.id, accountRef);
              assertLabelAccount(account);
              serviceOf(account, serviceCode);
              const parcels = await parcelsFor(view, undefined, context);
              if (!account.capabilities.rates) return { quote: null, label: null, failure: null };
              const answer = await quoteAccount(account, view, parcels, [serviceCode], context);
              const quote = 'quotes' in answer ? answer.quotes[0] : undefined;
              if (!quote) {
                throw shippingError('CARRIER_UNAVAILABLE', 'carrier_account_id', {
                  reason: 'failure' in answer ? answer.failure.code : 'no_rate',
                });
              }
              return {
                quote: { amount: quote.amount, currency: quote.currency },
                label: null,
                failure: null,
              };
            }
            const done = await purchase(
              {
                fulfillment_id: item.fulfillment_id,
                carrier_account_id: accountRef,
                service_code: serviceCode,
                ...(input.label_format ? { label_format: input.label_format } : {}),
              },
              context,
            );
            return { quote: null, label: done.row, failure: done.failure };
          });
          const cost = outcome.label?.cost_amount
            ? { amount: outcome.label.cost_amount, currency: outcome.label.cost_currency ?? '' }
            : outcome.quote;
          if (cost && !outcome.failure) {
            totals.set(cost.currency, (totals.get(cost.currency) ?? 0n) + units(cost.amount));
          }
          if (outcome.failure) failed += 1;
          else succeeded += 1;
          items.push({
            fulfillment_id: item.fulfillment_id,
            carrier_account_id: accountRef,
            service_code: serviceCode,
            quote: outcome.quote,
            label: outcome.label ? await present(outcome.label) : null,
            error: outcome.failure ? errorOf(outcome.failure) : null,
          });
        } catch (error) {
          if (!(error instanceof ApiError)) throw error;
          failed += 1;
          items.push({
            fulfillment_id: item.fulfillment_id,
            carrier_account_id: accountRef,
            service_code: serviceCode,
            quote: null,
            label: null,
            error: errorOf(error),
          });
        }
      }
      return {
        dry_run: dryRun,
        items,
        totals: [...totals.entries()].map(([currency, amount]) => ({
          amount: decimal(amount),
          currency,
        })),
        succeeded,
        failed,
      };
    }) satisfies OperationHandler<typeof shipmentLabelBulkPurchase>,

    void: (async (input, context) => {
      const environment = environmentOf(context);
      const current = await findLabel(environment.id, input.id, { lock: true });
      if (current.status !== 'purchased' && current.status !== 'void_failed') {
        throw shippingError('VOID_NOT_ALLOWED', 'id', { reason: 'status', status: current.status });
      }
      if (!VOIDABLE_TRACKING.has(current.tracking_status)) {
        throw shippingError('VOID_NOT_ALLOWED', 'id', {
          reason: 'in_transit',
          tracking_status: current.tracking_status,
        });
      }
      const account = await findAccount(
        environment.id,
        encodePublicId('cra', current.carrier_account_id),
        'id',
      );
      if (!account.capabilities.void) {
        throw shippingError('CAPABILITY_NOT_SUPPORTED', 'id', { capability: 'void' });
      }
      const now = deps.now();
      const request =
        account.app_id === null
          ? { carrier_shipment_id: current.external_shipment_id }
          : {
              carrier_account_id: encodePublicId('cra', account.id),
              mode: account.mode,
              external_shipment_id: current.external_shipment_id,
              tracking_number: current.tracking_number,
              reason: input.reason ?? null,
            };
      const result = await runtime.call(account, 'void_label', request, context, {
        appPoint: carrierVoidLabel,
        idempotencyKey: `void:${current.id}`,
        failOpen: true,
      });
      const parsed = result.ok ? CarrierAdapterVoidSchema.safeParse(result.output) : null;
      const answer = parsed?.success ? parsed.data : null;
      const outcome: 'voided' | 'pending' | 'rejected' =
        answer === null ? 'rejected' : (answer.status ?? (answer.voided ? 'voided' : 'rejected'));
      const set: Partial<typeof schema.shipmentLabel.$inferInsert> =
        outcome === 'voided'
          ? {
              status: 'voided',
              voided_at: now,
              void_refund_status: answer?.refund_expected ? 'pending' : 'not_applicable',
              tracking_stopped_at: now,
              next_poll_at: null,
              error_code: null,
              error_message: null,
            }
          : outcome === 'pending'
            ? { status: 'void_requested' }
            : {
                status: 'void_failed',
                error_code: result.ok ? 'CARRIER_VOID_REJECTED' : result.error.code,
                error_message: (result.ok
                  ? 'The carrier refused to void the label.'
                  : result.error.message
                ).slice(0, 2000),
              };
      const [updated] = await db
        .update(schema.shipmentLabel)
        .set({
          ...set,
          version: sql`${schema.shipmentLabel.version} + 1`,
          updated_at: now,
          updated_by_type: context.principal.actor.type,
          updated_by_id: context.principal.actor.id,
        })
        .where(eq(schema.shipmentLabel.id, current.id))
        .returning();
      const row = updated as LabelRow;
      await writeAudit(deps.audit, context, {
        operation: 'shipment_label.void',
        action: 'update',
        resource: { type: 'shipment_label', id: row.id, display: row.tracking_number ?? row.id },
        before: { status: current.status },
        after: { status: row.status, void_refund_status: row.void_refund_status },
        ...(input.reason ? { context: { reason: input.reason } } : {}),
      });
      if (row.status === 'voided') {
        await clearTracking(row, context);
        await emit(context, 'shipment.label.voided', row.id, {
          label_id: lblId(row.id),
          order_id: encodePublicId('ord', row.order_id),
          void_refund_status: row.void_refund_status,
        });
      }
      if (row.status === 'void_failed') {
        const window = !result.ok && result.error.adapter_code === 'VOID_WINDOW_EXPIRED';
        throw new CommittedFailure(
          !result.ok && !window
            ? shippingError('CARRIER_UNAVAILABLE', 'id', {
                adapter_code: result.error.adapter_code,
                message: result.error.message,
              })
            : shippingError('VOID_NOT_ALLOWED', 'id', {
                reason: window ? 'void_window' : 'carrier_rejected',
              }),
        );
      }
      return present(row);
    }) satisfies OperationHandler<typeof shipmentLabelVoid>,

    get: (async (input, context) => {
      const environment = environmentOf(context);
      return present(await findLabel(environment.id, input.id));
    }) satisfies OperationHandler<typeof shipmentLabelGet>,

    download: (async (input, context) => {
      const environment = environmentOf(context);
      const row = await findLabel(environment.id, input.id);
      if (row.label_asset_id === null) throw shippingError('LABEL_FILE_UNAVAILABLE', 'id');
      const filename = `label-${row.tracking_number ?? lblId(row.id)}.${row.label_format}`;
      const signed = await files.signedUrl(row.label_asset_id, filename, context);
      if (signed === null) throw shippingError('LABEL_FILE_UNAVAILABLE', 'id');
      await writeAudit(deps.audit, context, {
        operation: 'shipment_label.download',
        action: 'execute',
        resource: { type: 'shipment_label', id: row.id, display: row.tracking_number ?? row.id },
      });
      return { url: signed.url, expires_at: signed.expires_at, format: row.label_format };
    }) satisfies OperationHandler<typeof shipmentLabelDownload>,

    list: (async (input, context) => {
      const environment = environmentOf(context);
      const list = resolveList(input, LIST_SPEC);
      const cursorQuery = {
        op: 'shipment_label.list',
        filter: input.filter ?? null,
        search: list.search,
        sort: list.sort,
      };
      const after = list.after ? context.cursors.verify(list.after, cursorQuery) : undefined;
      const like = list.search ? `%${escapeLike(list.search)}%` : undefined;
      const search = like ? sql`tracking_number ilike ${like}` : sql`true`;
      const base = sql`environment_id = ${environment.id}
        and ${predicateToSql(list.filter, FILTER_COLUMNS)} and ${search}`;
      const found = await db.execute<{
        id: string;
        created_at: string;
        updated_at: string;
        purchased_at: string | null;
      }>(sql`
        select id, created_at, updated_at, purchased_at from shipment_label
        where ${base} and ${after ? keysetWhere(list.sort, after, SORT_COLUMNS) : sql`true`}
        order by ${orderBy(list.sort, SORT_COLUMNS)}
        limit ${list.first + 1}`);
      const page = buildPage(found.rows, list, cursorQuery, context.cursors);
      let total: number | undefined;
      if (list.includeTotal) {
        const counted = await db.execute<{ n: string }>(
          sql`select count(*)::text as n from shipment_label where ${base}`,
        );
        total = Number(counted.rows[0]?.n ?? 0);
      }
      const ids = page.items.map((item) => item.id);
      const rows =
        ids.length === 0
          ? []
          : await db
              .select()
              .from(schema.shipmentLabel)
              .where(inArray(schema.shipmentLabel.id, ids));
      const byId = new Map(rows.map((row) => [row.id, row]));
      const ordered = ids.map((id) => byId.get(id)).filter((row): row is LabelRow => !!row);
      return {
        items: await presentLabels(ordered),
        page_info: page.page_info,
        ...(total !== undefined ? { total_count: total } : {}),
      };
    }) satisfies OperationHandler<typeof shipmentLabelList>,
  };
}
