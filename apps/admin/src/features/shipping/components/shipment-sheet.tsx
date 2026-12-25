import type { ApiClientOptions } from '@commerce/api-client';
import type { LabelParcel, Shipment, ShipmentLabel } from '@commerce/contracts';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import type { ReactNode } from 'react';
import { useFormat, useT } from '../../../shared/i18n';
import { Button, ErrorPanel, Sheet } from '../../../shared/ui';
import { shipmentLabelQuery, shipmentQuery } from '../api/queries';
import { shipmentMessages as m } from '../lib/shipment-messages';
import { FINISHED } from '../lib/tracking-status';
import { LabelRow } from './fulfillment-labels';
import { ShipmentTracking } from './shipment-cells';
import { TrackingNumber, TrackingTimeline } from './tracking-timeline';

type Client = ApiClientOptions & { environmentId: string };

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex justify-between gap-4">
      <dt className="text-muted-fg">{label}</dt>
      <dd className="text-right">{children}</dd>
    </div>
  );
}

const textOf = (value: unknown) => (typeof value === 'string' ? value : '');

/** Name, street and city of the address the label was bought for. */
function recipientOf(label: ShipmentLabel): string {
  const address = label.recipient_address;
  return [
    [address['first_name'], address['last_name']].map(textOf).join(' ').trim(),
    textOf(address['street_address_1']),
    [address['postal_code'], address['city']].map(textOf).join(' ').trim(),
  ]
    .filter((part) => part !== '')
    .join(', ');
}

function Parcels({ parcels }: { parcels: readonly LabelParcel[] }) {
  const t = useT();
  const format = useFormat();
  return (
    <section className="flex flex-col gap-1 text-sm">
      <h2 className="font-semibold">{t(m.sheet.parcels)}</h2>
      <ul>
        {parcels.map((parcel) => (
          <li key={parcel.index} className="flex justify-between gap-4">
            <span>
              {parcel.tracking_number
                ? t(m.sheet.parcelNumber, {
                    index: parcel.index + 1,
                    number: parcel.tracking_number,
                  })
                : t(m.sheet.parcel, { index: parcel.index + 1 })}
            </span>
            <span className="num">
              {t(m.sheet.weight, { kg: format.number(parcel.weight_grams / 1000) })}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

function ShipmentDetails({
  client,
  shipment,
  canTrack,
  canManageLabels,
}: {
  client: Client;
  shipment: Shipment;
  canTrack: boolean;
  canManageLabels: boolean;
}) {
  const t = useT();
  const format = useFormat();
  const label = useQuery({
    ...shipmentLabelQuery(client, client.environmentId, shipment.id),
    enabled: shipment.kind === 'label',
  }).data;
  const open =
    (shipment.kind === 'manual' || shipment.label_status === 'purchased') &&
    shipment.tracking_status !== 'delivered';
  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col gap-2">
        <ShipmentTracking shipment={shipment} />
        <TrackingNumber number={shipment.tracking_number} url={shipment.tracking_url} />
      </div>
      <dl className="flex flex-col gap-1 text-sm">
        {shipment.fulfillment ? (
          <Fact label={t(m.columns.fulfillment)}>{shipment.fulfillment.number}</Fact>
        ) : null}
        {shipment.carrier ? <Fact label={t(m.columns.carrier)}>{shipment.carrier}</Fact> : null}
        {shipment.service_name ? (
          <Fact label={t(m.columns.service)}>{shipment.service_name}</Fact>
        ) : null}
        <Fact label={t(m.columns.lastUpdate)}>{format.dateTime(shipment.last_update_at)}</Fact>
        {shipment.estimated_delivery_on ? (
          <Fact label={t(m.columns.estimated)}>{format.date(shipment.estimated_delivery_on)}</Fact>
        ) : null}
        {shipment.delivered_at ? (
          <Fact label={t(m.columns.delivered)}>{format.dateTime(shipment.delivered_at)}</Fact>
        ) : null}
        {label ? <Fact label={t(m.sheet.recipient)}>{recipientOf(label)}</Fact> : null}
        {label?.cod_amount && label.cost ? (
          <Fact label={t(m.sheet.cod)}>{format.money(label.cod_amount, label.cost.currency)}</Fact>
        ) : null}
      </dl>
      <div>
        <Button asChild>
          <Link
            from="/$orgSlug/$storeSlug/$envSlug/shipments"
            to="/$orgSlug/$storeSlug/$envSlug/orders/$orderId"
            params={{ orderId: shipment.order.id }}
          >
            {t(m.sheet.openOrder)}
          </Link>
        </Button>
      </div>
      {label ? (
        <ul className="text-sm">
          <LabelRow client={client} label={label} canManage={canManageLabels} />
        </ul>
      ) : null}
      {label && label.parcels.length > 0 ? <Parcels parcels={label.parcels} /> : null}
      <TrackingTimeline
        client={client}
        target={
          shipment.kind === 'label' ? { label_id: shipment.id } : { fulfillment_id: shipment.id }
        }
        canRefresh={
          shipment.label_status === 'purchased' &&
          !(shipment.tracking_status && FINISHED.has(shipment.tracking_status))
        }
        canAdd={canTrack ? open : false}
      />
    </div>
  );
}

/** §12.10 the sheet of a shipment: facts, label actions, parcels and the tracking timeline. */
export function ShipmentSheet({
  client,
  id,
  canTrack,
  canManageLabels,
  onClose,
}: {
  client: Client;
  id: string;
  canTrack: boolean;
  canManageLabels: boolean;
  onClose: () => void;
}) {
  const t = useT();
  const found = useQuery(shipmentQuery(client, client.environmentId, id));
  const shipment = found.data?.items[0];
  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      size="md"
      title={
        shipment ? t(m.sheet.title, { number: shipment.order.number ?? '' }) : t(m.timeline.sheet)
      }
    >
      {found.isError ? (
        <ErrorPanel
          error={found.error}
          onRetry={() => {
            void found.refetch();
          }}
        />
      ) : null}
      {shipment ? (
        <ShipmentDetails
          client={client}
          shipment={shipment}
          canTrack={canTrack}
          canManageLabels={canManageLabels}
        />
      ) : found.isSuccess ? (
        <p className="text-sm">{t(m.sheet.notFound)}</p>
      ) : null}
    </Sheet>
  );
}
