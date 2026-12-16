import type { CarrierAccount } from '@commerce/contracts';
import { useT } from '../../../shared/i18n';
import { StatusBadge } from '../../../shared/ui';
import { carrierMessages as m } from '../lib/carrier-messages';

type Props = { row: CarrierAccount };

/** "3 of 4" enabled services. */
export function ServicesCell({ row }: Props) {
  const t = useT();
  return (
    <span className="num">
      {t(m.servicesCount, {
        enabled: row.services.filter((service) => service.enabled).length,
        total: row.services.length,
      })}
    </span>
  );
}

/** The capabilities of §12.5: rates, labels, tracking, pickup points, returns. */
export function CapabilitiesCell({ row }: Props) {
  const t = useT();
  const c = row.capabilities;
  const shown = [
    ['rates', c.rates],
    ['labels', c.labels],
    ['tracking', c.tracking_webhook || c.tracking_poll],
    ['pickup_points', c.pickup_points],
    ['return_labels', c.return_labels],
  ] as const;
  return (
    <span className="flex flex-wrap gap-1">
      {shown
        .filter(([, on]) => on)
        .map(([key]) => (
          <StatusBadge key={key} tone="neutral">
            {t(m.capabilities[key])}
          </StatusBadge>
        ))}
    </span>
  );
}
