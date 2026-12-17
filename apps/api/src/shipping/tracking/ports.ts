import { encodePublicId, type Order } from '@commerce/contracts';
import type { OperationContext, OperationHandlers } from '../../gateway/handlers.js';
import { orderOfFulfillment, recordShipmentEvent } from '../../orders/fulfillment-lookup.js';

// Ports of the tracking slice (F17.11). F18 is driven through its operations
// (`fulfillment.mark_shipped`, `fulfillment.mark_delivered`, `order.get`), run in-process in the
// caller's transaction; the two timeline entries without an operation go through
// `recordShipmentEvent` (BR-F17-42).

/** A fulfillment as tracking needs it: its order (raw uuid) and status. */
export type TrackedFulfillment = { orderUuid: string; status: string; carrier: string | null };

export interface TrackingOrders {
  /** The fulfillment (raw uuid), or null when it does not exist. */
  load(fulfillmentUuid: string, context: OperationContext): Promise<TrackedFulfillment | null>;
  markShipped(fulfillmentUuid: string, shippedAt: Date, context: OperationContext): Promise<void>;
  markDelivered(
    fulfillmentUuid: string,
    deliveredAt: Date,
    context: OperationContext,
  ): Promise<void>;
  /** Order timeline entry `shipment_exception` / `shipment_returned_to_sender` (F18 §5.10). */
  record(
    fulfillmentUuid: string,
    type: 'shipment_exception' | 'shipment_returned_to_sender',
    data: Record<string, unknown>,
    context: OperationContext,
  ): Promise<void>;
}

/** F18 through the operation handlers it binds. */
export class HandlerTrackingOrders implements TrackingOrders {
  constructor(private readonly handlers: OperationHandlers) {}

  #run<T>(name: string, input: unknown, context: OperationContext): Promise<T> {
    const handler = this.handlers.get(name);
    if (!handler) throw new Error(`The orders module does not serve "${name}".`);
    return handler(input as never, context) as Promise<T>;
  }

  async load(fulfillmentUuid: string, context: OperationContext) {
    const orderUuid = await orderOfFulfillment(fulfillmentUuid);
    if (orderUuid === null) return null;
    const order = await this.#run<Order>(
      'order.get',
      { id: encodePublicId('ord', orderUuid) },
      context,
    );
    const id = encodePublicId('ful', fulfillmentUuid);
    const fulfillment = order.fulfillments.find((entry) => entry.id === id);
    if (!fulfillment) return null;
    return { orderUuid, status: fulfillment.status, carrier: fulfillment.carrier ?? null };
  }

  async markShipped(fulfillmentUuid: string, shippedAt: Date, context: OperationContext) {
    await this.#run(
      'fulfillment.mark_shipped',
      {
        id: encodePublicId('ful', fulfillmentUuid),
        shipped_at: shippedAt.toISOString(),
        source: 'carrier',
      },
      context,
    );
  }

  async markDelivered(fulfillmentUuid: string, deliveredAt: Date, context: OperationContext) {
    await this.#run(
      'fulfillment.mark_delivered',
      {
        id: encodePublicId('ful', fulfillmentUuid),
        delivered_at: deliveredAt.toISOString(),
        source: 'carrier',
      },
      context,
    );
  }

  async record(
    fulfillmentUuid: string,
    type: 'shipment_exception' | 'shipment_returned_to_sender',
    data: Record<string, unknown>,
    context: OperationContext,
  ) {
    await recordShipmentEvent(context, fulfillmentUuid, type, data);
  }
}
