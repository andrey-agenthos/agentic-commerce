import type { schema } from '@commerce/db';

// F17 §8.11 tracking normalization. Adapters may answer a normalized status already (F24
// `TrackingStatus` or the F17 one); otherwise the carrier's raw code goes through the map below.
// An unknown code after `label_created` counts as `in_transit` (logged for adapter maintenance).

export type TrackingStatus = schema.TrackingStatus;
export type ExceptionReason = schema.TrackingExceptionReason;
export type Normalized = { status: TrackingStatus; exception_reason: ExceptionReason | null };

const F17: ReadonlySet<string> = new Set([
  'label_created',
  'in_transit',
  'out_for_delivery',
  'available_for_pickup',
  'delivered',
  'exception',
  'returned',
  'cancelled',
]);

/** F24 `TrackingStatus` spellings and other common synonyms. */
const SYNONYMS: Record<string, TrackingStatus> = {
  pre_transit: 'label_created',
  created: 'label_created',
  transit: 'in_transit',
  picked_up: 'in_transit',
  ready_for_pickup: 'available_for_pickup',
  failure: 'exception',
  failed_attempt: 'exception',
  return_to_sender: 'returned',
  returned_to_sender: 'returned',
  canceled: 'cancelled',
};

const EXCEPTION_REASONS: ReadonlySet<string> = new Set([
  'address_issue',
  'recipient_unavailable',
  'refused',
  'damaged',
  'lost',
  'customs_hold',
  'weather_delay',
  'pickup_expired',
  'other',
]);

type MapEntry = TrackingStatus | [TrackingStatus, ExceptionReason];

/** §8.11 maps of the reference carriers (raw code → normalized), lower-cased. */
const CARRIER_MAPS: Record<string, Record<string, MapEntry>> = {
  inpost: {
    created: 'label_created',
    confirmed: 'label_created',
    offers_prepared: 'label_created',
    dispatched_by_sender: 'in_transit',
    collected_from_sender: 'in_transit',
    taken_by_courier: 'in_transit',
    adopted_at_source_branch: 'in_transit',
    sent_from_source_branch: 'in_transit',
    adopted_at_sorting_center: 'in_transit',
    sent_from_sorting_center: 'in_transit',
    out_for_delivery: 'out_for_delivery',
    out_for_delivery_to_address: 'out_for_delivery',
    ready_to_pickup: 'available_for_pickup',
    ready_to_pickup_from_branch: 'available_for_pickup',
    delivered: 'delivered',
    pickup_time_expired: ['exception', 'pickup_expired'],
    avizo: ['exception', 'recipient_unavailable'],
    returned_to_sender: 'returned',
    canceled: 'cancelled',
  },
  dhl: {
    'pre-transit': 'label_created',
    transit: 'in_transit',
    delivered: 'delivered',
    rd: ['exception', 'refused'],
    nh: ['exception', 'recipient_unavailable'],
    failure: ['exception', 'other'],
  },
  dpd: {
    ready_to_send: 'label_created',
    pickup: 'in_transit',
    in_transport: 'in_transit',
    out_for_delivery: 'out_for_delivery',
    pickup_point: 'available_for_pickup',
    delivered: 'delivered',
    undelivered: ['exception', 'other'],
    returned: 'returned',
  },
};

const asStatus = (value: string | null | undefined): TrackingStatus | null => {
  if (!value) return null;
  const key = value.toLowerCase();
  if (F17.has(key)) return key as TrackingStatus;
  return SYNONYMS[key] ?? null;
};

const asReason = (value: string | null | undefined): ExceptionReason | null =>
  value && EXCEPTION_REASONS.has(value) ? (value as ExceptionReason) : null;

/**
 * The normalized status of one carrier event: the adapter's status when it is a known one, else
 * the carrier map of the raw code, else `in_transit` (after `label_created`) or `label_created`.
 */
export function normalizeEvent(
  carrier: string,
  event: {
    status?: string | null;
    exception_reason?: string | null;
    raw_status_code?: string | null;
  },
  current: TrackingStatus | null,
): Normalized & { mapped: boolean } {
  const direct = asStatus(event.status);
  if (direct !== null) {
    return {
      status: direct,
      exception_reason: direct === 'exception' ? (asReason(event.exception_reason) ?? 'other') : null,
      mapped: true,
    };
  }
  const code = event.raw_status_code?.toLowerCase();
  const entry = code ? CARRIER_MAPS[carrier]?.[code] : undefined;
  if (entry !== undefined) {
    const [status, reason] = Array.isArray(entry) ? entry : [entry, null];
    return {
      status,
      exception_reason: status === 'exception' ? (reason ?? 'other') : null,
      mapped: true,
    };
  }
  return {
    status: current === null ? 'label_created' : 'in_transit',
    exception_reason: null,
    mapped: false,
  };
}

/** Terminal statuses stop polling (BR-F17-43). */
export const TERMINAL: ReadonlySet<TrackingStatus> = new Set(['delivered', 'returned', 'cancelled']);

/** BR-F17-41 precedence among terminal statuses: delivered > returned > exception. */
const PRECEDENCE: Partial<Record<TrackingStatus, number>> = {
  exception: 1,
  returned: 2,
  delivered: 3,
};

/**
 * BR-F17-41: an event moves the label's status when it is not older than the current status, or
 * when its status has a higher precedence among the terminal ones.
 */
export function moves(
  current: { status: TrackingStatus | null; at: Date | null },
  next: { status: TrackingStatus; at: Date },
): boolean {
  if (current.status === null || current.at === null) return true;
  // `label_created` is set at purchase time (§8.14); any carrier scan of a later stage moves it,
  // whatever time the carrier reports.
  if (current.status === 'label_created' && next.status !== 'label_created') return true;
  if (next.at.getTime() >= current.at.getTime()) {
    // A delivered shipment is not moved back by a later scan of a lower status.
    if (current.status === 'delivered' && next.status !== 'delivered') return false;
    return true;
  }
  return (PRECEDENCE[next.status] ?? 0) > (PRECEDENCE[current.status] ?? 0);
}

/** Statuses that mean the parcel left the sender (BR-F17-42 `mark_shipped`). */
export const MOVING: ReadonlySet<TrackingStatus> = new Set([
  'in_transit',
  'out_for_delivery',
  'available_for_pickup',
  'delivered',
]);
