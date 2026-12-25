import { callOperation, operationQueryOptions, type ApiClientOptions } from '@commerce/api-client';
import { fulfillmentSetTracking, shipmentLabelList, type Fulfillment } from '@commerce/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useId, useState } from 'react';
import { useT } from '../../../shared/i18n';
import { Button, Checkbox, Dialog, Input } from '../../../shared/ui';
import { apiMessage } from '../lib/api-message';
import { shipmentMessages as m } from '../lib/shipment-messages';
import { TrackingNumber, TrackingSheet } from './tracking-timeline';

type Client = ApiClientOptions & { environmentId: string };

const isWebUrl = (value: string) => /^https?:\/\/[^\s/]+/.test(value) && URL.canParse(value);

/** The tracking number, carrier and tracking page of a fulfillment sent without a label. */
function TrackingNumberDialog({
  client,
  fulfillment,
  onClose,
}: {
  client: Client;
  fulfillment: Fulfillment;
  onClose: () => void;
}) {
  const t = useT();
  const id = useId();
  const queryClient = useQueryClient();
  const [number, setNumber] = useState(fulfillment.tracking_number ?? '');
  const [carrier, setCarrier] = useState(fulfillment.carrier ?? '');
  const [url, setUrl] = useState(fulfillment.tracking_url ?? '');
  const [notify, setNotify] = useState(true);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const trimmed = number.trim();
  const badUrl = url.trim() !== '' && !isWebUrl(url.trim());

  const save = async () => {
    setBusy(true);
    setProblem(null);
    try {
      await callOperation(client, fulfillmentSetTracking, {
        id: fulfillment.id,
        tracking_number: trimmed === '' ? null : trimmed,
        ...(carrier.trim() === '' ? {} : { carrier: carrier.trim() }),
        ...(url.trim() === '' ? {} : { tracking_url: url.trim() }),
        notify_customer: trimmed === '' ? false : notify,
      });
      await queryClient.invalidateQueries();
      onClose();
    } catch (error) {
      setProblem(apiMessage(error, t(m.number.failed)));
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={t(m.number.title)}
      footer={
        <Button
          variant="primary"
          disabled={busy || badUrl || (trimmed === '' && fulfillment.tracking_number === null)}
          onClick={() => void save()}
        >
          {t(m.number.save)}
        </Button>
      }
    >
      <div className="flex flex-col gap-3 text-sm">
        <div className="flex flex-col gap-1">
          <label htmlFor={`${id}-number`}>{t(m.columns.number)}</label>
          <Input
            id={`${id}-number`}
            maxLength={100}
            value={number}
            onChange={(event) => {
              setNumber(event.target.value);
            }}
          />
        </div>
        <div className="flex flex-col gap-1">
          <label htmlFor={`${id}-carrier`}>{t(m.columns.carrier)}</label>
          <Input
            id={`${id}-carrier`}
            maxLength={40}
            value={carrier}
            onChange={(event) => {
              setCarrier(event.target.value);
            }}
          />
        </div>
        <div className="flex flex-col gap-1">
          <label htmlFor={`${id}-url`}>{t(m.number.url)}</label>
          <Input
            id={`${id}-url`}
            maxLength={2000}
            value={url}
            aria-invalid={badUrl ? true : undefined}
            onChange={(event) => {
              setUrl(event.target.value);
            }}
          />
          {badUrl ? <p className="text-bad-fg text-xs">{t(m.number.badUrl)}</p> : null}
        </div>
        {trimmed === '' ? null : (
          <label className="flex items-center gap-2">
            <Checkbox checked={notify} onCheckedChange={setNotify} />
            <span>{t(m.number.notify)}</span>
          </label>
        )}
        {problem ? (
          <p role="alert" className="text-bad-fg">
            {problem}
          </p>
        ) : null}
      </div>
    </Dialog>
  );
}

/**
 * Tracking of a fulfillment without a bought label (F17.11): its number, the timeline and manual
 * statuses. With a live label the label row carries all of it, so only the number is shown.
 */
export function FulfillmentTracking({
  client,
  fulfillment,
  canTrack,
}: {
  client: Client;
  fulfillment: Fulfillment;
  /** `orders:fulfill`. */
  canTrack: boolean;
}) {
  const t = useT();
  const [dialog, setDialog] = useState<'number' | 'timeline' | null>(null);
  const labels = useQuery(
    operationQueryOptions(client, shipmentLabelList, {
      first: 20,
      filter: { fulfillment_id: { eq: fulfillment.id } },
    }),
  );
  const labelled = labels.data?.items.some((label) => label.status === 'purchased') ?? true;
  const cancelled = fulfillment.status === 'cancelled';
  const number = fulfillment.tracking_number;
  const close = () => {
    setDialog(null);
  };
  if (labelled || cancelled) {
    return number === null ? null : (
      <TrackingNumber number={number} url={fulfillment.tracking_url} />
    );
  }
  return (
    <div className="flex flex-col gap-2">
      {number === null ? null : <TrackingNumber number={number} url={fulfillment.tracking_url} />}
      <div className="flex flex-wrap gap-2">
        {canTrack ? (
          <Button
            onClick={() => {
              setDialog('number');
            }}
          >
            {t(number === null ? m.number.add : m.number.edit)}
          </Button>
        ) : null}
        {number === null && fulfillment.status !== 'shipped' ? null : (
          <Button
            onClick={() => {
              setDialog('timeline');
            }}
          >
            {t(m.timeline.track)}
          </Button>
        )}
      </div>
      {dialog === 'number' ? (
        <TrackingNumberDialog client={client} fulfillment={fulfillment} onClose={close} />
      ) : null}
      {dialog === 'timeline' ? (
        <TrackingSheet
          client={client}
          target={{ fulfillment_id: fulfillment.id }}
          number={number}
          url={fulfillment.tracking_url}
          canRefresh={false}
          canAdd={canTrack ? fulfillment.status !== 'delivered' : false}
          onClose={close}
        />
      ) : null}
    </div>
  );
}
