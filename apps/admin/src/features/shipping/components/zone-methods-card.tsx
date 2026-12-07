import { ApiRequestError, callOperation } from '@commerce/api-client';
import { shippingMethodReorder, type ShippingZone } from '@commerce/contracts';
import { ArrowDown, ArrowUp } from 'lucide-react';
import { useQueryClient } from '@tanstack/react-query';
import { useRouter } from '@tanstack/react-router';
import { useState } from 'react';
import { useAccess } from '../../../shared/access';
import { Card } from '../../../shared/form';
import { useT } from '../../../shared/i18n';
import { Button, StatusBadge } from '../../../shared/ui';
import { zoneQuery } from '../api/queries';
import { useEnvironment } from '../hooks/use-environment';
import { methodMessages as mm } from '../lib/method-messages';
import { shippingMessages as m } from '../lib/messages';
import { rateLabel } from './zone-cells';

const fulfillmentLabel = (type: string) =>
  Object.hasOwn(m.methods.fulfillment, type)
    ? m.methods.fulfillment[type as keyof typeof m.methods.fulfillment]
    : m.methods.fulfillment.ship_to_address;

/**
 * Card "Shipping methods" (F17 §12.2): the zone's methods in checkout order, each linking to the
 * method editor, with up and down buttons that reorder through `shipping_method.reorder`.
 */
export function ZoneMethodsCard({ zone }: { zone: ShippingZone }) {
  const t = useT();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { can } = useAccess();
  const { api, client, environmentId, base } = useEnvironment();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const methods = zone.methods;
  const writable = can('shipping:write');
  const editorHref = (id: string) => `${base}/settings/shipping/zones/${zone.id}/methods/${id}`;

  const move = async (from: number, to: number) => {
    const ids = methods.map((method) => method.id);
    const [moved] = ids.splice(from, 1);
    if (moved === undefined) return;
    ids.splice(to, 0, moved);
    setBusy(true);
    setProblem(null);
    try {
      await callOperation(client, shippingMethodReorder, { zone_id: zone.id, method_ids: ids });
      await queryClient.invalidateQueries({
        queryKey: zoneQuery(api, environmentId, zone.id).queryKey,
      });
    } catch (error) {
      setProblem(error instanceof ApiRequestError ? error.message : t(mm.list.reorderFailed));
    } finally {
      setBusy(false);
    }
  };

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
              {writable ? <th className="py-1 font-medium">{t(mm.list.order)}</th> : null}
            </tr>
          </thead>
          <tbody>
            {methods.map((method, index) => (
              <tr key={method.id} className="border-border border-t">
                <td className="py-1.5">
                  <a
                    href={editorHref(method.id)}
                    aria-label={t(mm.list.edit, { name: method.name })}
                    className="font-medium underline-offset-2 hover:underline"
                    onClick={(event) => {
                      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey)
                        return;
                      event.preventDefault();
                      void router.navigate({ href: editorHref(method.id) });
                    }}
                  >
                    {method.name}
                  </a>
                </td>
                <td className="py-1.5">{t(fulfillmentLabel(method.fulfillment_type))}</td>
                <td className="py-1.5">
                  <StatusBadge tone="neutral">{t(rateLabel(method.rate_type))}</StatusBadge>
                </td>
                <td className="py-1.5">
                  <StatusBadge tone={method.is_active ? 'ok' : 'neutral'}>
                    {t(method.is_active ? m.methods.active : m.methods.inactive)}
                  </StatusBadge>
                </td>
                {writable ? (
                  <td className="py-1.5">
                    <span className="flex gap-1">
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={busy || index === 0}
                        aria-label={t(mm.list.moveUp, { name: method.name })}
                        onClick={() => {
                          void move(index, index - 1);
                        }}
                      >
                        <ArrowUp aria-hidden="true" className="size-4" />
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={busy || index === methods.length - 1}
                        aria-label={t(mm.list.moveDown, { name: method.name })}
                        onClick={() => {
                          void move(index, index + 1);
                        }}
                      >
                        <ArrowDown aria-hidden="true" className="size-4" />
                      </Button>
                    </span>
                  </td>
                ) : null}
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {problem ? (
        <p role="alert" className="text-bad-fg text-sm">
          {problem}
        </p>
      ) : null}
      {writable ? (
        <div>
          <Button asChild variant="secondary">
            <a
              href={`${base}/settings/shipping/zones/${zone.id}/methods/new`}
              onClick={(event) => {
                if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey) return;
                event.preventDefault();
                void router.navigate({
                  href: `${base}/settings/shipping/zones/${zone.id}/methods/new`,
                });
              }}
            >
              {t(mm.list.add)}
            </a>
          </Button>
        </div>
      ) : null}
    </Card>
  );
}
