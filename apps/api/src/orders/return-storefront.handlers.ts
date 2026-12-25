import {
  customerError,
  decodePublicId,
  encodePublicId,
  orderError,
  shipmentLabelDownload,
  shipmentLabelList,
  type Return,
  type StorefrontReturn,
  type storefrontReturnCancelMine,
  type storefrontReturnEligibilityMine,
  type storefrontReturnGetLabel,
  type storefrontReturnGetMine,
  type storefrontReturnListMine,
  type storefrontReturnRequestMine,
} from '@commerce/contracts';
import { and, asc, db, eq, inArray, ne, schema, type SQL } from '@commerce/db';
import { environmentOf, invalid, notFound } from '../attributes/support.js';
import type { OperationContext, OperationHandler, OperationHandlers } from '../gateway/handlers.js';
import { invoke } from '../gateway/invoke.js';
import type { OrderDependencies } from './ports.js';
import { eligibilityOf, ensureReturnReasons, presentReturn, returnHandlers } from './returns.js';
import { loadOrderSettings } from './settings.js';

// F18 §9.11 the shopper's returns (slice F18.16, returns part) on the F18.11 staff returns
// (`returns.ts`). Each operation finds the order the shopper may see — their own with a customer
// token, or the order behind its token (guests; with the order email where the spec asks for
// it) — and then runs the staff step in process as the customer (`requested_by = customer`), so the
// rules, events, timeline and audit are the staff ones.

type OrderRow = schema.SalesOrderRow;
type ReturnRow = schema.OrderReturnRow;

const ord = (id: string) => encodePublicId('ord', id);
const ret = (id: string) => encodePublicId('ret', id);
const orl = (id: string) => encodePublicId('orl', id);

/** A placed order (not a draft) of the environment matching `where`. */
async function placedOrder(environmentId: string, where: SQL): Promise<OrderRow | undefined> {
  const [row] = await db
    .select()
    .from(schema.salesOrder)
    .where(
      and(
        eq(schema.salesOrder.environment_id, environmentId),
        ne(schema.salesOrder.status, 'draft'),
        where,
      ),
    )
    .limit(1);
  return row;
}

/** The signed-in shopper's own order by `ord_…` id or number; NOT_FOUND for anyone else's. */
async function ownOrder(context: OperationContext, reference: string, field: string) {
  const shopper = context.customer;
  if (!shopper) throw customerError('CUSTOMER_TOKEN_INVALID');
  const id = decodePublicId('ord', reference);
  const byReference =
    id === undefined
      ? eq(schema.salesOrder.number, reference.replace(/^#/, ''))
      : eq(schema.salesOrder.id, id);
  const row = await placedOrder(
    environmentOf(context).id,
    and(byReference, eq(schema.salesOrder.customer_id, shopper.customerId)) as SQL,
  );
  if (!row) throw notFound(field);
  return row;
}

/** The order behind its public token (guests). */
async function tokenOrder(context: OperationContext, token: string, field: string) {
  const row = await placedOrder(
    environmentOf(context).id,
    eq(schema.salesOrder.public_token, token),
  );
  if (!row) throw notFound(field);
  return row;
}

/** The context of the staff step: the shopper as actor, with what the step needs. */
function asShopper(context: OperationContext, permissions: readonly string[]): OperationContext {
  return {
    ...context,
    principal: {
      ...context.principal,
      actor: { type: 'customer', id: context.customer?.customerId ?? null },
      permissions: new Set([...context.principal.permissions, ...permissions]),
    },
  };
}

const sameEmail = (a: string | undefined, b: string | null) =>
  a !== undefined && b !== null && a.trim().toLowerCase() === b.toLowerCase();

/** Exactly one of the shopper's `id` and the order `token`; `email` must match when required. */
async function accessibleOrder(
  context: OperationContext,
  input: { id?: string | undefined; token?: string | undefined; email?: string | undefined },
  options: { idField: string; needEmail: boolean },
): Promise<OrderRow> {
  if ((input.id === undefined) === (input.token === undefined)) {
    throw invalid(input.id === undefined ? options.idField : 'token', 'give_id_or_token');
  }
  if (input.id !== undefined) return ownOrder(context, input.id, options.idField);
  const row = await tokenOrder(context, input.token ?? '', 'token');
  if (options.needEmail) {
    if (input.email === undefined) throw invalid('email', 'required');
    if (!sameEmail(input.email, row.customer_email)) throw notFound('token');
  }
  return row;
}

/** Whether the shopper may see the order: their own, or the one behind `token`. */
function mayAccess(context: OperationContext, order: OrderRow, token: string | undefined): boolean {
  if (token !== undefined) return order.public_token === token;
  const shopper = context.customer;
  return shopper !== undefined && order.customer_id === shopper.customerId;
}

async function loadOrderRow(orderId: string): Promise<OrderRow | undefined> {
  const [row] = await db
    .select()
    .from(schema.salesOrder)
    .where(eq(schema.salesOrder.id, orderId))
    .limit(1);
  return row;
}

/** Variant names of order lines (the staff `Return` carries the product name only). */
async function variantNames(orderLineRefs: readonly string[]): Promise<Map<string, string | null>> {
  const ids = [...new Set(orderLineRefs.flatMap((ref) => decodePublicId('orl', ref) ?? []))];
  if (ids.length === 0) return new Map();
  const rows = await db
    .select({ id: schema.orderLine.id, variant_name: schema.orderLine.variant_name })
    .from(schema.orderLine)
    .where(inArray(schema.orderLine.id, ids));
  return new Map(rows.map((row) => [orl(row.id), row.variant_name]));
}

/** The F17 return label of a return that can be fetched (bought, not voided). */
async function returnLabel(handlers: OperationHandlers, context: OperationContext, row: ReturnRow) {
  const labels = await invoke(
    handlers,
    shipmentLabelList,
    { first: 100, filter: { return_id: { eq: ret(row.id) } } },
    context,
  );
  return labels.items.find(
    (label) =>
      label.return_id === ret(row.id) &&
      label.status === 'purchased' &&
      (label.has_label_file || label.return_code !== null),
  );
}

const SHOPPER_RETURN_ACTIONS: Partial<Record<ReturnRow['status'], string[]>> = {
  requested: ['cancel'],
  approved: ['cancel'],
};

function shopperReturn(
  value: Return,
  names: ReadonlyMap<string, string | null>,
  labelAvailable: boolean,
): StorefrontReturn {
  const actions = [...(SHOPPER_RETURN_ACTIONS[value.status] ?? [])];
  if (labelAvailable) actions.push('get_label');
  return {
    id: value.id,
    number: value.number,
    order_id: value.order_id,
    order_number: value.order_number,
    status: value.status,
    return_method: value.return_method,
    currency: value.currency,
    items_value_amount: value.items_value_amount,
    return_shipping_fee_amount: value.return_shipping_fee_amount,
    restocking_fee_amount: value.restocking_fee_amount,
    customer_comment: value.customer_comment,
    rejection_reason: value.rejection_reason,
    return_deadline_at: value.return_deadline_at,
    lines: value.lines.map((line) => ({
      order_line_id: line.order_line_id,
      product_name: line.product_name,
      variant_name: names.get(line.order_line_id) ?? null,
      quantity_requested: line.quantity_requested,
      quantity_approved: line.quantity_approved,
      quantity_received: line.quantity_received,
      reason: line.reason === null ? null : { code: line.reason.code, name: line.reason.name },
      resolution: line.resolution,
    })),
    label_available: labelAvailable,
    requested_at: value.requested_at,
    approved_at: value.approved_at,
    rejected_at: value.rejected_at,
    received_at: value.received_at,
    completed_at: value.completed_at,
    cancelled_at: value.cancelled_at,
    available_actions: actions,
  };
}

/**
 * Resolutions a shopper may choose of the ones the channel allows: a refund, or store credit when
 * the order belongs to a customer account (BR-F18-66). An exchange needs a variant choice the
 * storefront does not offer yet.
 */
function shopperResolutions(
  allowed: readonly string[],
  order: Pick<OrderRow, 'customer_id'>,
): ('refund' | 'store_credit')[] {
  return (['refund', 'store_credit'] as const).filter(
    (resolution) =>
      allowed.includes(resolution) && (resolution === 'refund' || order.customer_id !== null),
  );
}

export function storefrontReturnHandlers(deps: OrderDependencies, handlers: OperationHandlers) {
  const staff = returnHandlers(deps);

  async function presentForShopper(
    context: OperationContext,
    row: ReturnRow,
  ): Promise<StorefrontReturn> {
    const label = await returnLabel(handlers, context, row);
    const value = await presentReturn(row);
    const names = await variantNames(value.lines.map((line) => line.order_line_id));
    return shopperReturn(value, names, label !== undefined);
  }

  /** A return of an order the shopper may see; NOT_FOUND for anyone else's. */
  async function accessibleReturn(
    context: OperationContext,
    reference: string,
    token: string | undefined,
  ): Promise<{ row: ReturnRow; order: OrderRow }> {
    const environment = environmentOf(context);
    const id = decodePublicId('ret', reference);
    if (id === undefined) throw notFound('id');
    const [row] = await db
      .select()
      .from(schema.orderReturn)
      .where(
        and(eq(schema.orderReturn.environment_id, environment.id), eq(schema.orderReturn.id, id)),
      )
      .limit(1);
    const order = row ? await loadOrderRow(row.order_id) : undefined;
    if (!row || !order || !mayAccess(context, order, token)) throw notFound('id');
    return { row, order };
  }

  return {
    eligibilityMine: (async (input, context) => {
      const order = await accessibleOrder(
        context,
        { id: input.order_id, token: input.token },
        { idField: 'order_id', needEmail: false },
      );
      const settings = await loadOrderSettings(order.channel_id);
      const lines = await eligibilityOf(deps, order, settings, {
        now: deps.now(),
        overridePolicy: false,
        storefront: true,
      });
      await ensureReturnReasons();
      const reasons = await db
        .select()
        .from(schema.returnReason)
        .where(
          and(
            eq(schema.returnReason.is_active, true),
            eq(schema.returnReason.is_customer_selectable, true),
            ne(schema.returnReason.applies_to, 'refund'),
          ),
        )
        .orderBy(asc(schema.returnReason.sort), asc(schema.returnReason.code));
      const translations =
        reasons.length === 0
          ? []
          : await db
              .select()
              .from(schema.returnReasonTranslation)
              .where(
                and(
                  eq(schema.returnReasonTranslation.locale, order.customer_locale),
                  eq(schema.returnReasonTranslation.status, 'published'),
                ),
              );
      return {
        order_id: ord(order.id),
        allowed_resolutions: shopperResolutions(settings.allowed_return_resolutions, order),
        return_methods:
          settings.return_label_mode === 'none'
            ? ['own_shipping' as const]
            : ['label' as const, 'own_shipping' as const],
        reasons: reasons.map((reason) => {
          const translated = translations.find((entry) => entry.return_reason_id === reason.id);
          return {
            code: reason.code,
            name: translated?.name ?? reason.name,
            description: translated?.description ?? reason.description,
            // Without storefront uploads (F09) a description stands in for the photo.
            requires_comment: reason.requires_comment || reason.requires_photo,
            requires_photo: reason.requires_photo,
          };
        }),
        lines: lines.map((entry) => ({
          order_line_id: orl(entry.line.id),
          product_name: entry.line.product_name,
          variant_name: entry.line.variant_name,
          returnable_quantity: entry.returnable,
          window_ends_at: entry.windowEndsAt ? entry.windowEndsAt.toISOString() : null,
          reasons_not_returnable: entry.reasons,
          whole_bundle_line_id: entry.wholeBundle === null ? null : orl(entry.wholeBundle),
        })),
      };
    }) satisfies OperationHandler<typeof storefrontReturnEligibilityMine>,

    requestMine: (async (input, context) => {
      const order = await accessibleOrder(
        context,
        { id: input.order_id, token: input.token, email: input.email },
        { idField: 'order_id', needEmail: true },
      );
      const settings = await loadOrderSettings(order.channel_id);
      const methods =
        settings.return_label_mode === 'none' ? ['own_shipping'] : ['label', 'own_shipping'];
      if (input.return_method !== undefined && !methods.includes(input.return_method)) {
        throw invalid('return_method', 'not_offered');
      }
      const resolutions: string[] = shopperResolutions(settings.allowed_return_resolutions, order);
      if (!resolutions.includes(input.resolution)) {
        throw orderError('RETURN_NOT_ALLOWED', 'resolution', { reason: 'resolution_not_allowed' });
      }
      // The staff request with `requested_by = customer`: storefront eligibility (returns
      // allowed in the channel) and customer-selectable reasons only (BR-F18-50..52).
      const created = await staff.request(
        asShopper(context, []),
        order,
        {
          order_id: ord(order.id),
          lines: input.lines.map((line) => ({
            order_line_id: line.order_line_id,
            quantity: line.quantity,
            reason_code: line.reason_code,
            ...(line.comment === undefined ? {} : { comment: line.comment }),
            ...(line.photo_asset_ids === undefined
              ? {}
              : { photo_asset_ids: line.photo_asset_ids }),
            resolution: input.resolution,
          })),
          return_method:
            input.return_method ??
            (settings.return_label_mode === 'none' ? 'own_shipping' : 'label'),
          ...(input.comment === undefined ? {} : { customer_comment: input.comment }),
          approve_now: false,
          override_policy: false,
        },
        'customer',
      );
      const { row } = await accessibleReturn(context, created.id, input.token);
      return presentForShopper(context, row);
    }) satisfies OperationHandler<typeof storefrontReturnRequestMine>,

    listMine: (async (input, context) => {
      const environment = environmentOf(context);
      let orderIds: string[];
      if (input.token !== undefined || input.order_id !== undefined) {
        const order = await accessibleOrder(
          context,
          { id: input.order_id, token: input.token },
          { idField: 'order_id', needEmail: false },
        );
        orderIds = [order.id];
      } else {
        const shopper = context.customer;
        if (!shopper) throw customerError('CUSTOMER_TOKEN_INVALID');
        const orders = await db
          .select({ id: schema.salesOrder.id })
          .from(schema.salesOrder)
          .where(
            and(
              eq(schema.salesOrder.environment_id, environment.id),
              eq(schema.salesOrder.customer_id, shopper.customerId),
            ),
          );
        orderIds = orders.map((order) => order.id);
      }
      const rows =
        orderIds.length === 0
          ? []
          : await db
              .select()
              .from(schema.orderReturn)
              .where(inArray(schema.orderReturn.order_id, orderIds));
      rows.sort((a, b) => b.requested_at.getTime() - a.requested_at.getTime());
      const items = [];
      for (const row of rows.slice(0, 100)) items.push(await presentForShopper(context, row));
      return { items };
    }) satisfies OperationHandler<typeof storefrontReturnListMine>,

    getMine: (async (input, context) => {
      const { row } = await accessibleReturn(context, input.id, input.token);
      return presentForShopper(context, row);
    }) satisfies OperationHandler<typeof storefrontReturnGetMine>,

    returnCancelMine: (async (input, context) => {
      const { row } = await accessibleReturn(context, input.id, input.token);
      // A machine reason (no free text from the storefront): the shopper withdrew the request.
      await staff.cancel({ id: ret(row.id), reason: 'customer_request' }, asShopper(context, []));
      const after = await accessibleReturn(context, input.id, input.token);
      return presentForShopper(context, after.row);
    }) satisfies OperationHandler<typeof storefrontReturnCancelMine>,

    getLabel: (async (input, context) => {
      const { row } = await accessibleReturn(context, input.id, input.token);
      const label = await returnLabel(handlers, context, row);
      if (!label) throw orderError('LABEL_NOT_AVAILABLE', 'id');
      const file = !label.has_label_file
        ? null
        : await invoke(
            handlers,
            shipmentLabelDownload,
            { id: label.id },
            asShopper(context, ['assets:read', 'assets:read_private']),
          );
      return {
        url: file?.url ?? null,
        expires_at: file?.expires_at ?? null,
        format: file?.format ?? null,
        return_code: label.return_code,
        carrier: label.carrier,
        tracking_number: label.tracking_number,
      };
    }) satisfies OperationHandler<typeof storefrontReturnGetLabel>,
  };
}
