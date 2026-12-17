import { ApiRequestError, callOperation, type ApiClientOptions } from '@commerce/api-client';
import {
  ORDER_HOLD_REASON_VALUES,
  RISK_SIGNALS,
  orderPlaceHold,
  orderReleaseHold,
  type Order,
} from '@commerce/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { useT } from '../../../shared/i18n';
import { Button, Dialog, Select, StatusBadge, Textarea } from '../../../shared/ui';
import { orderMessages as m } from '../messages';

type Props = {
  client: ApiClientOptions & { environmentId: string };
  order: Order;
};

type Reason = (typeof ORDER_HOLD_REASON_VALUES)[number];

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="flex flex-col gap-1 text-sm">
      <span>{label}</span>
      {children}
    </label>
  );
}

/** Runs an order action and refreshes; the first API error becomes the problem line. */
function useRun(fallback: string) {
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const run = async (action: () => Promise<unknown>, after?: () => void) => {
    setBusy(true);
    setProblem(null);
    try {
      await action();
      after?.();
      await queryClient.invalidateQueries();
    } catch (error) {
      const first = error instanceof ApiRequestError ? error.body?.errors[0] : undefined;
      setProblem(first?.message ?? fallback);
    } finally {
      setBusy(false);
    }
  };
  return { busy, problem, run };
}

/** §12.2 header action: Put on hold, with reason and note (slice F18.15). */
export function PlaceHoldAction({ client, order }: Props) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState<Reason>('manual');
  const [note, setNote] = useState('');
  const { busy, problem, run } = useRun(t(m.hold.failed));
  return (
    <>
      <Button
        onClick={() => {
          setReason('manual');
          setNote('');
          setOpen(true);
        }}
      >
        {t(m.hold.place)}
      </Button>
      <Dialog
        open={open}
        onOpenChange={setOpen}
        title={t(m.hold.placeTitle)}
        description={t(m.hold.placeBody)}
        footer={
          <Button
            variant="primary"
            disabled={busy}
            onClick={() => {
              void run(
                () =>
                  callOperation(client, orderPlaceHold, {
                    id: order.id,
                    reason,
                    ...(note.trim() === '' ? {} : { note: note.trim() }),
                  }),
                () => {
                  setOpen(false);
                },
              );
            }}
          >
            {t(m.hold.submit)}
          </Button>
        }
      >
        <div className="flex flex-col gap-3">
          <Field label={t(m.hold.reason)}>
            <Select
              aria-label={t(m.hold.reason)}
              value={reason}
              onValueChange={(value) => {
                setReason(value as Reason);
              }}
              options={ORDER_HOLD_REASON_VALUES.map((value) => ({
                value,
                label: t(m.hold.reasons[value]),
              }))}
            />
          </Field>
          <Field label={t(m.hold.note)}>
            <Textarea
              rows={2}
              value={note}
              onChange={(event) => {
                setNote(event.target.value);
              }}
            />
          </Field>
          {problem ? (
            <p role="alert" className="text-bad-fg text-sm">
              {problem}
            </p>
          ) : null}
        </div>
      </Dialog>
    </>
  );
}

/** §12.2 the On hold banner: reason, note and Release hold (orders:release_hold). */
export function OrderHoldBanner({ client, order }: Props) {
  const t = useT();
  const { busy, problem, run } = useRun(t(m.hold.failed));
  if (!order.is_on_hold || !order.hold) return null;
  return (
    <div role="status" className="border-border flex flex-col gap-2 rounded-lg border p-3 text-sm">
      <p>{t(m.hold.banner, { reason: t(m.hold.reasons[order.hold.reason]) })}</p>
      {order.hold.note ? <p className="whitespace-pre-wrap">{order.hold.note}</p> : null}
      {order.available_actions.includes('release_hold') ? (
        <div>
          <Button
            variant="primary"
            disabled={busy}
            onClick={() => {
              void run(() => callOperation(client, orderReleaseHold, { id: order.id }));
            }}
          >
            {t(m.hold.release)}
          </Button>
        </div>
      ) : null}
      {problem ? (
        <p role="alert" className="text-bad-fg text-sm">
          {problem}
        </p>
      ) : null}
    </div>
  );
}

const RISK_TONES = { unknown: 'neutral', low: 'ok', medium: 'warn', high: 'bad' } as const;

/** §12.2 the risk card: level, score and the signals of the assessment (§8.15). */
export function OrderRiskCard({ order }: { order: Order }) {
  const t = useT();
  const signals = order.risk.signals as { code?: string; label?: string; source?: string }[];
  // Built-in signals have F26 messages; app signals bring their own label.
  const labelOf = (signal: (typeof signals)[number]) =>
    signal.source === 'built_in' && signal.code !== undefined && signal.code in RISK_SIGNALS
      ? t(RISK_SIGNALS[signal.code as keyof typeof RISK_SIGNALS].message)
      : (signal.label ?? signal.code ?? '');
  return (
    <section className="border-border rounded-lg border p-3 text-sm">
      <h2 className="mb-2 font-semibold">{t(m.risk.title)}</h2>
      <div className="flex flex-wrap items-center gap-2">
        <StatusBadge tone={RISK_TONES[order.risk.level]}>
          {t(m.risk.level[order.risk.level])}
        </StatusBadge>
        {order.risk.score === null ? null : (
          <span className="text-muted-fg num">
            {t(m.risk.score, { score: Number(order.risk.score) })}
          </span>
        )}
      </div>
      {order.risk.level === 'unknown' ? null : signals.length === 0 ? (
        <p className="text-muted-fg mt-2">{t(m.risk.noSignals)}</p>
      ) : (
        <ul className="mt-2 flex list-disc flex-col gap-1 pl-4">
          {signals.map((signal, index) => (
            <li key={`${signal.code ?? ''}-${String(index)}`}>{labelOf(signal)}</li>
          ))}
        </ul>
      )}
    </section>
  );
}
