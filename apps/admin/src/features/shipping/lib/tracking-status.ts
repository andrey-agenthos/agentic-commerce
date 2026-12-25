import { TRACKING_STATUS_VALUES } from '@commerce/contracts';
import type { StatusTone } from '../../../shared/ui';
import { shipmentMessages as m } from './shipment-messages';

type TrackingStatus = (typeof TRACKING_STATUS_VALUES)[number];

const TONES: Record<TrackingStatus, StatusTone> = {
  label_created: 'neutral',
  in_transit: 'info',
  out_for_delivery: 'info',
  available_for_pickup: 'warn',
  delivered: 'ok',
  exception: 'bad',
  returned: 'warn',
  cancelled: 'neutral',
};

/** The badge of each normalized tracking status (F17 §8.11). */
export const TRACKING_STATUS = Object.fromEntries(
  TRACKING_STATUS_VALUES.map((value) => [value, { label: m.tracking[value], tone: TONES[value] }]),
) as Record<TrackingStatus, { label: (typeof m.tracking)[TrackingStatus]; tone: StatusTone }>;

/** Statuses after which the carrier sends nothing more. */
export const FINISHED: ReadonlySet<TrackingStatus> = new Set([
  'delivered',
  'returned',
  'cancelled',
]);
