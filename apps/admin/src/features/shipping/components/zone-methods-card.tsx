import type { ShippingZone } from '@commerce/contracts';
import { Card } from '../../../shared/form';
import { useT } from '../../../shared/i18n';
import { StatusBadge } from '../../../shared/ui';
import { shippingMessages as m } from '../lib/messages';
import { rateLabel } from './zone-cells';

const fulfillmentLabel = (type: string) =>
  Object.hasOwn(m.methods.fulfillment, type)
    ? m.methods.fulfillment[type as keyof typeof m.methods.fulfillment]
    : m.methods.fulfillment.ship_to_address;

/**
 * Card "Shipping methods": the slot the method editor (F17.2) fills. Until then it lists the
 * zone's methods read-only with their localized fulfillment and rate labels.
 */
export function ZoneMethodsCard({ methods }: { methods: ShippingZone['methods'] }) {
  const t = useT();
  return (
    <Card title={t(m.methods.title)}>
      {methods.length === 0 ? (
        <p className="text-muted-fg text-sm">{t(m.methods.empty)}</p>
      ) : (
        <table className="w-full text-sm">
          <thead>
            <tr className="text-muted-fg text-left text-xs">
              <th className="py-1 font-medium">{t(m.methods.name)}</th>
              <th className="py-1 font-medium">{t(m.methods.type)}</th>
              <th className="py-1 font-medium">{t(m.methods.rate)}</th>
              <th className="py-1 font-medium">{t(m.methods.active)}</th>
            </tr>
          </thead>
          <tbody>
            {methods.map((method) => (
              <tr key={method.id} className="border-border border-t">
                <td className="py-1.5">{method.name}</td>
                <td className="py-1.5">{t(fulfillmentLabel(method.fulfillment_type))}</td>
                <td className="py-1.5">
                  <StatusBadge tone="neutral">{t(rateLabel(method.rate_type))}</StatusBadge>
                </td>
                <td className="py-1.5">
                  <StatusBadge tone={method.is_active ? 'ok' : 'neutral'}>
                    {t(method.is_active ? m.methods.active : m.methods.inactive)}
                  </StatusBadge>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Card>
  );
}
