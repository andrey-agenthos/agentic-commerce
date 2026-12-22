// BR-F19-54 and BR-F19-160: the cart or order an enrollment is about is read again at each step,
// through F15 `checkout.get` and F18 `order.get` (03 C-27).
import { ApiError, checkoutGet, orderGet, type Operation } from '@commerce/contracts';
import { db, schema, sql } from '@commerce/db';
import type { z } from 'zod';
import { orderObject } from '../automations/notifications.js';
import { systemOperationContext } from '../automations/sending.js';
import type { OperationHandlers } from '../gateway/handlers.js';
import { invoke } from '../gateway/invoke.js';
import { createCursorCodec } from '../lists/cursor.js';
import { withPermissions } from './facts.js';
import type { StepContext } from './steps/types.js';

export type Subject = {
  /** `checkout` or `order` as templates and conditions read them. */
  objects: Record<string, unknown>;
  /** Why the subject can no longer be written about, or null. */
  gone:
    | 'checkout_completed'
    | 'checkout_emptied'
    | 'order_cancelled'
    | 'order_returned'
    | 'subject_missing'
    | null;
};

export async function environmentContext(organizationId: string, environmentId: string) {
  const found = await db.execute<{
    type: 'production' | 'staging' | 'development';
    store_id: string;
  }>(sql`select type, store_id from ${schema.environment} where id = ${environmentId}`);
  const row = found.rows[0];
  const context = systemOperationContext({
    id: environmentId,
    organizationId,
    kind: row?.type ?? 'production',
  });
  // Operations that write (a code is issued) audit under the environment's store.
  // And their lists sign cursors.
  return {
    ...context,
    environment: context.environment && { ...context.environment, storeId: row?.store_id ?? '' },
    cursors: createCursorCodec('journeys'),
  };
}

export class SubjectReader {
  constructor(private readonly handlers: OperationHandlers) {}

  async read(
    organizationId: string,
    environmentId: string,
    context: StepContext,
  ): Promise<Subject> {
    const { subject, data } = context.trigger;
    const isCheckout = context.trigger.type.startsWith('checkout.');
    const orderId = context.trigger.type.startsWith('order.')
      ? ((data['order'] as { id?: string } | undefined)?.id ?? subject.id)
      : null;
    if (isCheckout && subject.id) {
      const checkout = await this.find(organizationId, environmentId, checkoutGet, subject.id);
      if (!checkout) return { objects: {}, gone: 'subject_missing' };
      const gone =
        checkout.status !== 'active' && checkout.status !== 'completing'
          ? 'checkout_completed'
          : checkout.lines.length === 0
            ? 'checkout_emptied'
            : null;
      return {
        gone,
        objects: {
          checkout: {
            // What the trigger said (recovery link, furthest step) and the cart as it is now.
            ...data,
            id: checkout.id,
            channel: checkout.channel.slug,
            currency: checkout.currency,
            item_count: checkout.lines.reduce((sum, line) => sum + line.quantity, 0),
            lines: checkout.lines.map((line) => ({
              product_name: line.variant?.product.name ?? null,
              variant_name: line.variant?.name ?? null,
              sku: line.variant?.sku ?? null,
              product_id: line.variant?.product.id ?? null,
              quantity: line.quantity,
              unit_price: line.unit_price.gross,
              total: line.total.gross,
            })),
            subtotal: checkout.totals.subtotal.gross,
            discount_total: checkout.totals.discount_total,
            shipping_total: checkout.totals.shipping.gross,
            total: checkout.totals.total.gross,
            voucher_codes: checkout.promo_codes.map((promo) => promo.code),
            last_activity_at: checkout.last_activity_at,
          },
        },
      };
    }
    if (orderId) {
      const order = await this.find(organizationId, environmentId, orderGet, orderId);
      if (!order) return { objects: {}, gone: 'subject_missing' };
      const gone =
        order.status === 'cancelled' || order.status === 'expired'
          ? 'order_cancelled'
          : order.status === 'returned' || order.status === 'partially_returned'
            ? 'order_returned'
            : null;
      return {
        gone,
        objects: {
          order: orderObject(order),
          ...(data['fulfillment'] ? { fulfillment: data['fulfillment'] } : {}),
        },
      };
    }
    return { objects: {}, gone: null };
  }

  private async find<O extends Operation>(
    organizationId: string,
    environmentId: string,
    operation: O,
    id: string,
  ): Promise<z.output<O['output']> | null> {
    try {
      const context = await environmentContext(organizationId, environmentId);
      return await invoke(
        this.handlers,
        operation,
        { id } as z.input<O['input']>,
        withPermissions(context, 'checkouts:read', 'orders:read'),
      );
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) return null;
      throw error;
    }
  }
}
