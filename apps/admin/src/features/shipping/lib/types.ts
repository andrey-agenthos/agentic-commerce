import type { ShippingZone } from '@commerce/contracts';
import type { ListRow } from '../../../shared/list';

export type ZoneRow = ShippingZone & ListRow;

/** What a tracking timeline belongs to: a bought label, or a fulfillment tracked without one. */
export type TrackingTarget = { label_id: string } | { fulfillment_id: string };
