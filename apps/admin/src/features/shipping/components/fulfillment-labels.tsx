import { callOperation, operationQueryOptions, type ApiClientOptions } from '@commerce/api-client';
import {
  shipmentLabelDownload,
  shipmentLabelList,
  shipmentLabelPurchase,
  shipmentLabelQuote,
  shipmentLabelVoid,
  type LabelQuote,
  type ShipmentLabel,
} from '@commerce/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useFormat, useT } from '../../../shared/i18n';
import {
  Button,
  Checkbox,
  ConfirmDialog,
  Dialog,
  RadioGroup,
  RadioGroupItem,
  StatusBadge,
} from '../../../shared/ui';
import { apiMessage } from '../lib/api-message';
import { LABEL_TONES, labelMessages as m } from '../lib/label-messages';
import { shipmentMessages } from '../lib/shipment-messages';
import { TrackingSheet } from './tracking-timeline';

type Client = ApiClientOptions & { environmentId: string };

const quoteKey = (quote: LabelQuote) => `${quote.carrier_account.id}:${quote.service_code}`;

/** The buy-label dialog: quotes of the label accounts, then the purchase (§8.14, §12.7). */
function BuyLabelDialog({
  client,
  fulfillmentId,
  additional,
  open,
  onOpenChange,
}: {
  client: Client;
  fulfillmentId: string;
  additional: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const t = useT();
  const format = useFormat();
  const queryClient = useQueryClient();
  const [chosen, setChosen] = useState<string | null>(null);
  const [ship, setShip] = useState(true);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const quoted = useQuery({
    ...operationQueryOptions(client, shipmentLabelQuote, { fulfillment_id: fulfillmentId }),
    enabled: open,
    staleTime: 0,
  });
  const data = quoted.data;
  const suggested = data?.suggested
    ? `${data.suggested.carrier_account_id}:${data.suggested.service_code}`
    : null;
  const selectedKey = chosen ?? suggested ?? (data?.quotes[0] ? quoteKey(data.quotes[0]) : null);
  const selected = data?.quotes.find((quote) => quoteKey(quote) === selectedKey) ?? null;

  const buy = async () => {
    if (!selected) return;
    setBusy(true);
    setProblem(null);
    try {
      await callOperation(client, shipmentLabelPurchase, {
        fulfillment_id: fulfillmentId,
        carrier_account_id: selected.carrier_account.id,
        service_code: selected.service_code,
        ...(selected.rate_reference ? { rate_reference: selected.rate_reference } : {}),
        allow_additional: additional,
        mark_as_shipped: ship,
      });
      onOpenChange(false);
      await queryClient.invalidateQueries();
    } catch (error) {
      setProblem(apiMessage(error, t(m.failed)));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={t(m.dialogTitle)}
      description={t(m.dialogBody)}
      footer={
        <Button
          variant="primary"
          disabled={busy || !selected}
          onClick={() => {
            void buy();
          }}
        >
          {selected
            ? t(m.purchase, { amount: format.money(selected.amount, selected.currency) })
            : t(m.purchaseNoQuote)}
        </Button>
      }
    >
      <div className="flex flex-col gap-3 text-sm">
        {quoted.isPending ? <p className="text-muted-fg">{t(m.quoting)}</p> : null}
        {quoted.isError ? (
          <p role="alert" className="text-bad-fg">
            {apiMessage(quoted.error, t(m.failed))}
          </p>
        ) : null}
        {data ? (
          <>
            <p className="text-muted-fg">
              {t(m.summary, {
                count: data.parcels.length,
                amount: format.money(data.customer_paid.amount, data.customer_paid.currency),
              })}
            </p>
            {data.quotes.length === 0 ? <p>{t(m.noQuotes)}</p> : null}
            <RadioGroup
              value={selectedKey ?? ''}
              onValueChange={(value) => {
                setChosen(value);
              }}
            >
              {data.quotes.map((quote) => {
                const key = quoteKey(quote);
                return (
                  <label key={key} className="flex items-center gap-3">
                    <RadioGroupItem value={key} />
                    <span className="min-w-0 flex-1">
                      {t(m.service, {
                        account: quote.carrier_account.name,
                        service: quote.service_name,
                      })}
                      {quote.transit_days_min !== null && quote.transit_days_max !== null ? (
                        <span className="text-muted-fg">
                          {t(m.transit, {
                            min: quote.transit_days_min,
                            max: quote.transit_days_max,
                          })}
                        </span>
                      ) : null}
                    </span>
                    <span className="num">{format.money(quote.amount, quote.currency)}</span>
                  </label>
                );
              })}
            </RadioGroup>
            {data.failures.map((failure) => (
              <p key={failure.carrier_account_id} className="text-muted-fg">
                {t(m.quoteFailed, { name: failure.carrier_account_id })}
              </p>
            ))}
            <label className="flex items-center gap-2">
              <Checkbox checked={ship} onCheckedChange={setShip} />
              <span>{t(m.markShipped)}</span>
            </label>
          </>
        ) : null}
        {problem ? (
          <p role="alert" className="text-bad-fg">
            {problem}
          </p>
        ) : null}
      </div>
    </Dialog>
  );
}

/** One label row: status, tracking, cost, print and void. */
export function LabelRow({
  client,
  label,
  canManage,
  onTrack,
}: {
  client: Client;
  label: ShipmentLabel;
  canManage: boolean;
  /** Opens the label's tracking timeline; without it there is no Track button. */
  onTrack?: () => void;
}) {
  const t = useT();
  const format = useFormat();
  const queryClient = useQueryClient();
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const run = async (action: () => Promise<unknown>) => {
    setBusy(true);
    setProblem(null);
    try {
      await action();
    } catch (error) {
      setProblem(apiMessage(error, t(m.failed)));
    } finally {
      setBusy(false);
    }
  };
  const voidable =
    canManage &&
    (label.status === 'purchased' || label.status === 'void_failed') &&
    (label.tracking_status === null || label.tracking_status === 'label_created');

  const trackable = onTrack !== undefined && label.status === 'purchased';

  return (
    <li className="border-border flex flex-col gap-1 border-t pt-2">
      <div className="flex items-center justify-between gap-2">
        <span>
          {t(m.service, {
            account: label.carrier_account.name ?? label.carrier,
            service: label.service_name,
          })}
        </span>
        <StatusBadge tone={LABEL_TONES[label.status]}>{t(m.statuses[label.status])}</StatusBadge>
      </div>
      {label.tracking_number ? (
        <p className="num">{t(m.tracking, { number: label.tracking_number })}</p>
      ) : null}
      {label.cost ? (
        <p className="text-muted-fg num">
          {t(m.cost, { amount: format.money(label.cost.amount, label.cost.currency) })}
        </p>
      ) : null}
      {label.status === 'failed' && label.error?.message ? (
        <p className="text-bad-fg">{t(m.error, { message: label.error.message })}</p>
      ) : null}
      {label.has_label_file || voidable || trackable ? (
        <div className="flex flex-wrap gap-2">
          {trackable ? (
            <Button onClick={onTrack}>{t(shipmentMessages.timeline.track)}</Button>
          ) : null}
          {label.has_label_file && label.status === 'purchased' ? (
            <Button
              disabled={busy}
              onClick={() => {
                void run(async () => {
                  const file = await callOperation(client, shipmentLabelDownload, {
                    id: label.id,
                  });
                  window.open(file.url, '_blank', 'noopener');
                });
              }}
            >
              {t(m.download)}
            </Button>
          ) : null}
          {voidable ? (
            <Button
              disabled={busy}
              onClick={() => {
                setConfirm(true);
              }}
            >
              {t(m.void)}
            </Button>
          ) : null}
        </div>
      ) : null}
      {problem ? (
        <p role="alert" className="text-bad-fg">
          {problem}
        </p>
      ) : null}
      <ConfirmDialog
        open={confirm}
        onOpenChange={setConfirm}
        title={t(m.voidTitle)}
        body={t(m.voidBody)}
        confirmLabel={t(m.void)}
        destructive
        onConfirm={() => {
          setConfirm(false);
          void run(async () => {
            await callOperation(client, shipmentLabelVoid, { id: label.id });
            await queryClient.invalidateQueries();
          });
        }}
      />
    </li>
  );
}

/**
 * The labels of one fulfillment and the Buy shipping label action (F17 §12.7, slice F17.10).
 * `canBuy` is `shipping:labels` + `orders:fulfill`; the list needs only `orders:read`.
 */
export function FulfillmentLabels({
  client,
  fulfillmentId,
  status,
  canBuy,
  canTrack = false,
}: {
  client: Client;
  fulfillmentId: string;
  status: string;
  canBuy: boolean;
  /** `orders:fulfill`: add tracking statuses by hand. */
  canTrack?: boolean;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [tracked, setTracked] = useState<ShipmentLabel | null>(null);
  const listed = useQuery(
    operationQueryOptions(client, shipmentLabelList, {
      first: 20,
      filter: { fulfillment_id: { eq: fulfillmentId } },
    }),
  );
  const labels = listed.data?.items ?? [];
  const hasLive = labels.some((label) => label.status === 'purchased');
  const buyable =
    canBuy && (status === 'pending' || status === 'fulfilled' || status === 'shipped');
  if (labels.length === 0 && !buyable) return null;

  return (
    <div className="mt-3 flex flex-col gap-2">
      {labels.length > 0 ? (
        <>
          <h3 className="font-medium">{t(m.heading)}</h3>
          <ul className="flex flex-col gap-2">
            {labels.map((label) => (
              <LabelRow
                key={label.id}
                client={client}
                label={label}
                canManage={canBuy}
                onTrack={() => {
                  setTracked(label);
                }}
              />
            ))}
          </ul>
        </>
      ) : null}
      {buyable ? (
        <div>
          <Button
            onClick={() => {
              setOpen(true);
            }}
          >
            {hasLive ? t(m.buyAnother) : t(m.buy)}
          </Button>
          <BuyLabelDialog
            client={client}
            fulfillmentId={fulfillmentId}
            additional={hasLive}
            open={open}
            onOpenChange={setOpen}
          />
        </div>
      ) : null}
      {tracked ? (
        <TrackingSheet
          client={client}
          target={{ label_id: tracked.id }}
          number={tracked.tracking_number}
          url={tracked.tracking_url}
          canRefresh
          canAdd={canTrack}
          onClose={() => {
            setTracked(null);
          }}
        />
      ) : null}
    </div>
  );
}
