// F17 §9.6 shipment tracking (slice F17.11): tracking events of labels and fulfillments, manual
// events, a forced poll, the Shipments list (§12.10), the ingest endpoint of app carriers, and the shipment events of §10.1.
// Handlers: apps/api/src/shipping/tracking.
import { z } from 'zod';
import { eventRegistry } from '../events.js';
import { listInput, listOutput } from '../list.js';
import {
  LABEL_STATUS_VALUES,
  ShipmentLabelSchema,
  TRACKING_STATUS_VALUES,
} from './shipment-label.js';
import { registry } from './registry.js';

export const TRACKING_EXCEPTION_REASON_VALUES = [
  'address_issue',
  'recipient_unavailable',
  'refused',
  'damaged',
  'lost',
  'customs_hold',
  'weather_delay',
  'pickup_expired',
  'other',
] as const;
export const TRACKING_EVENT_SOURCE_VALUES = ['webhook', 'poll', 'manual', 'app'] as const;
/** §9.6 `shipment_tracking.ingest` accepts at most this many events a call. */
export const MAX_TRACKING_INGEST_EVENTS = 500;

const Reference = z.string().min(1).max(300);

export const TrackingLocationSchema = z.object({
  city: z.string().max(200).nullish(),
  postal_code: z.string().max(20).nullish(),
  country: z.string().max(2).nullish(),
  facility: z.string().max(200).nullish(),
  latitude: z.number().min(-90).max(90).nullish(),
  longitude: z.number().min(-180).max(180).nullish(),
});

/** §5.14 one normalized tracking event. */
export const ShipmentTrackingEventSchema = z.object({
  label_id: z.string().nullable(),
  fulfillment_id: z.string().nullable(),
  return_id: z.string().nullable(),
  order_id: z.string(),
  carrier: z.string(),
  tracking_number: z.string(),
  status: z.enum(TRACKING_STATUS_VALUES),
  exception_reason: z.enum(TRACKING_EXCEPTION_REASON_VALUES).nullable(),
  raw_status_code: z.string().nullable(),
  raw_status_text: z.string().nullable(),
  description: z.string().nullable(),
  location: TrackingLocationSchema.nullable(),
  occurred_at: z.string(),
  received_at: z.string(),
  source: z.enum(TRACKING_EVENT_SOURCE_VALUES),
  is_latest: z.boolean(),
  created_by: z.object({ type: z.string(), id: z.string().nullable() }).nullable(),
});
export type ShipmentTrackingEvent = z.infer<typeof ShipmentTrackingEventSchema>;

export const shipmentTrackingListEvents = registry.define({
  name: 'shipment_tracking.list_events',
  surface: 'admin',
  kind: 'read_action',
  title: 'List tracking events',
  summary:
    'The tracking events of a label, a fulfillment or an order (exactly one of `label_id`, `fulfillment_id`, `order_id`), newest first: normalized status, exception reason, the carrier’s raw code and text, location, time and source (webhook, poll, manual, app).',
  input: z.object({
    label_id: Reference.optional(),
    fulfillment_id: Reference.optional(),
    order_id: Reference.optional(),
    limit: z.coerce.number().int().min(1).max(500).optional(),
  }),
  output: z.object({ events: z.array(ShipmentTrackingEventSchema) }),
  http: { method: 'GET', path: '/shipment-tracking/events' },
  permissions: ['orders:read'],
});

export const shipmentTrackingAddEvent = registry.define({
  name: 'shipment_tracking.add_event',
  surface: 'admin',
  kind: 'action',
  title: 'Add a tracking event',
  summary:
    'Records a manual tracking status for a label (`label_id`) or a fulfillment without a label (`fulfillment_id`), e.g. an own-fleet delivery or a claimed non-delivery (`exception`). It moves the tracking status like a carrier event and drives the fulfillment (shipped, delivered). `exception_reason` only with `exception`.',
  input: z.object({
    label_id: Reference.optional(),
    fulfillment_id: Reference.optional(),
    status: z.enum(TRACKING_STATUS_VALUES),
    exception_reason: z.enum(TRACKING_EXCEPTION_REASON_VALUES).optional(),
    occurred_at: z.iso.datetime({ offset: true }),
    description: z.string().min(1).max(1000).optional(),
    location: TrackingLocationSchema.optional(),
  }),
  output: ShipmentTrackingEventSchema,
  permissions: ['orders:fulfill'],
});

export const shipmentTrackingRefresh = registry.define({
  name: 'shipment_tracking.refresh',
  surface: 'admin',
  kind: 'action',
  title: 'Refresh tracking',
  summary:
    'Polls the carrier for a label’s tracking now and ingests what it returns. At most once a minute per label (RATE_LIMITED). CAPABILITY_NOT_SUPPORTED when the carrier cannot be polled.',
  input: z.object({ label_id: Reference }),
  output: z.object({
    label: ShipmentLabelSchema,
    ingested: z.number().int(),
    events: z.array(ShipmentTrackingEventSchema),
  }),
  permissions: ['orders:read'],
  externalEffects: true,
});

/** §12.10: a shipment without a tracking update for this many days is stuck. */
export const SHIPMENT_STUCK_DAYS = 3;
export const SHIPMENT_KIND_VALUES = ['label', 'manual'] as const;

/** §12.10 a row of the Shipments list: a label, or a fulfillment tracked without one. */
export const ShipmentSchema = z.object({
  /** The label (`lbl_…`) or, for a manual shipment, the fulfillment (`ful_…`). */
  id: z.string(),
  kind: z.enum(SHIPMENT_KIND_VALUES),
  order: z.object({ id: z.string(), number: z.string().nullable() }),
  fulfillment: z.object({ id: z.string(), number: z.string() }).nullable(),
  return_id: z.string().nullable(),
  is_return: z.boolean(),
  channel_id: z.string().nullable(),
  carrier: z.string().nullable(),
  carrier_account: z.object({ id: z.string(), name: z.string().nullable() }).nullable(),
  service_code: z.string().nullable(),
  /** The label’s service, or the shipping method of a manual shipment. */
  service_name: z.string().nullable(),
  tracking_number: z.string().nullable(),
  tracking_url: z.string().nullable(),
  /** Null for a manual shipment, whose parcels are not recorded. */
  parcels_count: z.number().int().nullable(),
  /** Null for a manual shipment. */
  label_status: z.enum(LABEL_STATUS_VALUES).nullable(),
  tracking_status: z.enum(TRACKING_STATUS_VALUES).nullable(),
  /** The last tracking update, else when the shipment started. */
  last_update_at: z.string(),
  is_stuck: z.boolean(),
  estimated_delivery_on: z.string().nullable(),
  delivered_at: z.string().nullable(),
  cost: z.object({ amount: z.string(), currency: z.string() }).nullable(),
  has_label_file: z.boolean(),
  created_at: z.string(),
  updated_at: z.string(),
});
export type Shipment = z.infer<typeof ShipmentSchema>;

export const shipmentList = registry.define({
  name: 'shipment.list',
  surface: 'admin',
  kind: 'list',
  title: 'List shipments',
  summary:
    'Every parcel on its way, newest first: bought labels, and fulfillments that have a tracking number or tracking events but no label (`kind: manual`). Filter by kind, order_id, carrier, carrier_account_id, service_code, channel_id, label_status, tracking_status, is_return, is_stuck (not finished and no tracking update for 3 days), created_at and delivered_at; `search` matches the tracking number and the order number. Sort by created_at, last_update_at or estimated_delivery_on. Channel-restricted callers see only their channels.',
  input: listInput(),
  output: listOutput(ShipmentSchema),
  permissions: ['orders:read'],
});

export const TrackingIngestEventInput = z.object({
  tracking_number: z.string().min(1).max(100),
  status: z.enum(TRACKING_STATUS_VALUES),
  exception_reason: z.enum(TRACKING_EXCEPTION_REASON_VALUES).optional(),
  occurred_at: z.iso.datetime({ offset: true }),
  raw_status_code: z.string().min(1).max(100).optional(),
  raw_status_text: z.string().max(500).optional(),
  description: z.string().max(1000).optional(),
  location: TrackingLocationSchema.optional(),
  estimated_delivery_on: z.iso.date().optional(),
});

export const shipmentTrackingIngest = registry.define({
  name: 'shipment_tracking.ingest',
  surface: 'admin',
  kind: 'action',
  title: 'Ingest tracking events',
  summary:
    'For app carriers: pushes up to 500 normalized tracking events of the labels bought through `carrier_account_id`. Events are deduplicated; events for unknown tracking numbers are counted as `unmatched` and not stored.',
  input: z.object({
    carrier_account_id: Reference,
    events: z.array(TrackingIngestEventInput).min(1).max(MAX_TRACKING_INGEST_EVENTS),
  }),
  output: z.object({
    ingested: z.number().int(),
    duplicates: z.number().int(),
    unmatched: z.number().int(),
  }),
  permissions: ['shipping:tracking_ingest'],
  mcp: { exclude: true },
});

// ---------------------------------------------------------------------------------------------
// Events (§10.1)

const ShipmentEventData = z.object({
  label_id: z.string().nullable(),
  fulfillment_id: z.string().nullable(),
  return_id: z.string().nullable(),
  order_id: z.string(),
  is_return: z.boolean(),
  carrier: z.string(),
  tracking_number: z.string(),
  status: z.enum(TRACKING_STATUS_VALUES),
  previous_status: z.enum(TRACKING_STATUS_VALUES).nullable(),
  exception_reason: z.enum(TRACKING_EXCEPTION_REASON_VALUES).nullable(),
  occurred_at: z.string(),
  location: TrackingLocationSchema.nullable(),
  estimated_delivery_on: z.string().nullable(),
});

const SAMPLE = {
  label_id: 'lbl_2KqX7mQ2nWc9RtYb1KzLpE',
  fulfillment_id: 'ful_2KqX7mQ2nWc9RtYb1KzLpE',
  return_id: null,
  order_id: 'ord_2KqX7mQ2nWc9RtYb1KzLpE',
  is_return: false,
  carrier: 'inpost',
  tracking_number: '6200123456789012345678',
  status: 'in_transit' as const,
  previous_status: 'label_created' as const,
  exception_reason: null,
  occurred_at: '2026-12-04T09:12:00.000Z',
  location: { city: 'Warszawa', facility: 'WAW-1' },
  estimated_delivery_on: '2026-12-05',
};

function shipmentEvent<T extends z.ZodRawShape>(
  type: string,
  description: string,
  status: (typeof TRACKING_STATUS_VALUES)[number],
  extra: T,
  sampleExtra: Record<string, unknown> = {},
) {
  const data = ShipmentEventData.extend(extra);
  return eventRegistry.define({
    type,
    emitterModule: 'F17',
    subjectType: 'shipment_label',
    description,
    data,
    sample: { ...SAMPLE, status, ...sampleExtra } as unknown as z.input<typeof data>,
    requiredPermission: 'orders:read',
  });
}

export const shipmentTrackingUpdated = shipmentEvent(
  'shipment.tracking.updated',
  'The normalized tracking status of a label (or of a fulfillment without a label) changed.',
  'in_transit',
  {},
);
export const shipmentInTransit = shipmentEvent(
  'shipment.in_transit',
  'A shipment is on its way.',
  'in_transit',
  {},
);
export const shipmentOutForDelivery = shipmentEvent(
  'shipment.out_for_delivery',
  'A shipment is out for delivery.',
  'out_for_delivery',
  {},
);
export const shipmentAvailableForPickup = shipmentEvent(
  'shipment.available_for_pickup',
  'A shipment waits at its pickup point.',
  'available_for_pickup',
  {
    pickup_point: z
      .object({ provider: z.string(), external_id: z.string(), name: z.string().nullable() })
      .nullable(),
  },
  { pickup_point: { provider: 'inpost', external_id: 'WAW23M', name: null } },
);
export const shipmentDelivered = shipmentEvent(
  'shipment.delivered',
  'Every parcel of a shipment was delivered.',
  'delivered',
  { delivered_at: z.string() },
  { delivered_at: '2026-12-05T16:42:10.000Z' },
);
export const shipmentException = shipmentEvent(
  'shipment.exception',
  'A shipment has a delivery problem (address issue, refused, lost, …).',
  'exception',
  {},
  { exception_reason: 'recipient_unavailable' },
);
export const shipmentReturned = shipmentEvent(
  'shipment.returned',
  'A shipment is being returned to the sender.',
  'returned',
  {},
);
