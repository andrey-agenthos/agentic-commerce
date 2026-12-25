import { callOperation, type ApiClientOptions } from '@commerce/api-client';
import {
  shipmentTrackingAddEvent,
  TRACKING_EXCEPTION_REASON_VALUES,
  TRACKING_STATUS_VALUES,
} from '@commerce/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { useId, useState } from 'react';
import { useT } from '../../../shared/i18n';
import { DateTimeInput } from '../../../shared/inputs';
import { Button, Dialog, Input, Select, Textarea } from '../../../shared/ui';
import { useEnvironment } from '../hooks/use-environment';
import { apiMessage } from '../lib/api-message';
import { shipmentMessages as m } from '../lib/shipment-messages';
import type { TrackingTarget } from '../lib/types';
import { TRACKING_STATUS } from '../lib/tracking-status';

type Status = (typeof TRACKING_STATUS_VALUES)[number];
type Reason = (typeof TRACKING_EXCEPTION_REASON_VALUES)[number];

/** What staff can report: a label is created by buying it. */
const REPORTED = TRACKING_STATUS_VALUES.filter((value) => value !== 'label_created');

/** §12.10 Add manual event: a status the carrier does not report (own courier, a phone call). */
export function TrackingEventDialog({
  client,
  target,
  onClose,
}: {
  client: ApiClientOptions & { environmentId: string };
  target: TrackingTarget;
  onClose: () => void;
}) {
  const t = useT();
  const id = useId();
  const { dashboard } = useEnvironment();
  const queryClient = useQueryClient();
  const [status, setStatus] = useState<Status>('in_transit');
  const [reason, setReason] = useState<Reason>('recipient_unavailable');
  const [when, setWhen] = useState(() => new Date().toISOString());
  const [city, setCity] = useState('');
  const [description, setDescription] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const save = async () => {
    if (when === '' || Date.parse(when) > Date.now()) {
      setProblem(t(m.event.whenRequired));
      return;
    }
    setBusy(true);
    setProblem(null);
    try {
      await callOperation(client, shipmentTrackingAddEvent, {
        ...target,
        status,
        ...(status === 'exception' ? { exception_reason: reason } : {}),
        occurred_at: when,
        ...(city.trim() === '' ? {} : { location: { city: city.trim() } }),
        ...(description.trim() === '' ? {} : { description: description.trim() }),
      });
      await queryClient.invalidateQueries();
      onClose();
    } catch (error) {
      setProblem(apiMessage(error, t(m.event.failed)));
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={t(m.event.title)}
      description={t(m.event.body)}
      footer={
        <Button variant="primary" disabled={busy} onClick={() => void save()}>
          {t(m.event.save)}
        </Button>
      }
    >
      <div className="flex flex-col gap-3 text-sm">
        <div className="flex flex-col gap-1">
          <label htmlFor={`${id}-status`}>{t(m.event.status)}</label>
          <Select
            id={`${id}-status`}
            value={status}
            onValueChange={(value) => {
              setStatus(value as Status);
            }}
            options={REPORTED.map((value) => ({ value, label: t(TRACKING_STATUS[value].label) }))}
          />
        </div>
        {status === 'exception' ? (
          <div className="flex flex-col gap-1">
            <label htmlFor={`${id}-reason`}>{t(m.event.reason)}</label>
            <Select
              id={`${id}-reason`}
              value={reason}
              onValueChange={(value) => {
                setReason(value as Reason);
              }}
              options={TRACKING_EXCEPTION_REASON_VALUES.map((value) => ({
                value,
                label: t(m.reasons[value]),
              }))}
            />
          </div>
        ) : null}
        <div className="flex flex-col gap-1">
          <span>{t(m.event.when)}</span>
          <DateTimeInput
            mode="datetime"
            label={t(m.event.when)}
            value={when}
            onChange={setWhen}
            timeZone={dashboard.store_settings.timezone}
          />
        </div>
        <div className="flex flex-col gap-1">
          <label htmlFor={`${id}-city`}>{t(m.event.city)}</label>
          <Input
            id={`${id}-city`}
            maxLength={200}
            value={city}
            onChange={(event) => {
              setCity(event.target.value);
            }}
          />
        </div>
        <div className="flex flex-col gap-1">
          <label htmlFor={`${id}-note`}>{t(m.event.description)}</label>
          <Textarea
            id={`${id}-note`}
            rows={2}
            maxLength={1000}
            value={description}
            onChange={(event) => {
              setDescription(event.target.value);
            }}
          />
        </div>
        {problem ? (
          <p role="alert" className="text-bad-fg">
            {problem}
          </p>
        ) : null}
      </div>
    </Dialog>
  );
}
