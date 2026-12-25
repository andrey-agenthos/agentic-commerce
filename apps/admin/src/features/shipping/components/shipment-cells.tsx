import type { Shipment } from '@commerce/contracts';
import { useT } from '../../../shared/i18n';
import { StatusBadge } from '../../../shared/ui';
import { shipmentMessages as m } from '../lib/shipment-messages';
import { TRACKING_STATUS } from '../lib/tracking-status';

/** The tracking badge, with a second one when nothing came from the carrier for days. */
export function ShipmentTracking({
  shipment,
}: {
  shipment: Pick<Shipment, 'tracking_status' | 'is_stuck'>;
}) {
  const t = useT();
  const status = shipment.tracking_status ? TRACKING_STATUS[shipment.tracking_status] : null;
  return (
    <span className="flex flex-wrap gap-1">
      {status ? <StatusBadge tone={status.tone}>{t(status.label)}</StatusBadge> : null}
      {shipment.is_stuck ? <StatusBadge tone="bad">{t(m.stuck)}</StatusBadge> : null}
    </span>
  );
}
