import {
  encodePublicId,
  type CarrierDocument,
  type Fulfillment,
  type Order,
} from '@commerce/contracts';
import type { OperationContext, OperationHandlers } from '../../gateway/handlers.js';
import { orderOfFulfillment } from '../../orders/fulfillment-lookup.js';

// Ports of the label slice (F17.10). F18 is reached through its operations (`order.get`,
// `fulfillment.set_tracking`, `fulfillment.mark_shipped`, `channel_order_settings.get`), run
// in-process inside the request's transaction; label files go to F09 through `LabelFiles`.

export type LabelFulfillment = { order: Order; fulfillment: Fulfillment };

/** F18 as labels use it. Ids are public (`ful_…`, `ord_…`, `ch_…`) unless named raw. */
export interface LabelOrders {
  /** The fulfillment (raw uuid) and its order, or null when either does not exist. */
  load(fulfillmentUuid: string, context: OperationContext): Promise<LabelFulfillment | null>;
  setTracking(
    fulfillmentId: string,
    input: {
      tracking_number: string | null;
      tracking_url?: string;
      carrier?: string;
      notify_customer?: boolean;
    },
    context: OperationContext,
  ): Promise<void>;
  markShipped(
    fulfillmentId: string,
    input: { notify_customer?: boolean },
    context: OperationContext,
  ): Promise<void>;
  /** The channel's `mark_shipped_on_label_purchase` (F18 §5.14). */
  markShippedOnLabelPurchase(channelId: string, context: OperationContext): Promise<boolean>;
}

/** F18 through the operation handlers it binds. */
export class HandlerLabelOrders implements LabelOrders {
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
    const fulfillmentId = encodePublicId('ful', fulfillmentUuid);
    const fulfillment = order.fulfillments.find((entry) => entry.id === fulfillmentId);
    return fulfillment ? { order, fulfillment } : null;
  }

  async setTracking(
    fulfillmentId: string,
    input: Parameters<LabelOrders['setTracking']>[1],
    context: OperationContext,
  ) {
    await this.#run('fulfillment.set_tracking', { id: fulfillmentId, ...input }, context);
  }

  async markShipped(
    fulfillmentId: string,
    input: { notify_customer?: boolean },
    context: OperationContext,
  ) {
    await this.#run('fulfillment.mark_shipped', { id: fulfillmentId, ...input }, context);
  }

  async markShippedOnLabelPurchase(channelId: string, context: OperationContext) {
    const settings = await this.#run<{ mark_shipped_on_label_purchase: boolean }>(
      'channel_order_settings.get',
      { channel_id: channelId },
      context,
    );
    return settings.mark_shipped_on_label_purchase;
  }
}

/** A label file to store: the carrier's documents (one per parcel or one merged). */
export type LabelFileInput = {
  /** Raw uuid of the label. */
  labelId: string;
  format: 'pdf' | 'zpl' | 'png';
  filename: string;
  documents: readonly CarrierDocument[];
};

/**
 * F09 private assets for label files (BR-F17-40). F09 has no in-process contract yet to store a
 * generated file in `System/Labels`, so the default stores nothing (`store` answers null and the
 * label has no file); `signedUrl` goes through F09 `asset.signed_url`.
 */
export interface LabelFiles {
  /** Stores the documents as one private file; the asset (raw uuid), or null when none is stored. */
  store(input: LabelFileInput, context: OperationContext): Promise<string | null>;
  /** A signed URL (15 min) of a stored file. */
  signedUrl(
    assetId: string,
    filename: string,
    context: OperationContext,
  ): Promise<{ url: string; expires_at: string | null } | null>;
}

export const LABEL_URL_TTL_SECONDS = 900;

export class F09LabelFiles implements LabelFiles {
  constructor(private readonly handlers: OperationHandlers) {}

  store(): Promise<string | null> {
    return Promise.resolve(null);
  }

  async signedUrl(assetId: string, filename: string, context: OperationContext) {
    const handler = this.handlers.get('asset.signed_url');
    if (!handler) return null;
    const out = (await handler(
      {
        id: encodePublicId('ast', assetId),
        type: 'original',
        ttl_s: LABEL_URL_TTL_SECONDS,
        download: true,
        filename,
      },
      context,
    )) as { url: string; expires_at: string | null };
    return out;
  }
}
