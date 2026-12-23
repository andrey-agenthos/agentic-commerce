import { ApiRequestError, callOperation } from '@commerce/api-client';
import { giftCardBulkDeactivate, type GiftCard } from '@commerce/contracts';
import { useEffect, useState } from 'react';
import { useFormat, useT } from '../../../shared/i18n';
import type { BulkDialogProps } from '../../../shared/list';
import { Button, Dialog, Input, RadioGroup, RadioGroupItem, Textarea } from '../../../shared/ui';
import { Labeled } from './section';
import { giftCardMessages as m } from '../lib/messages';

const MONEY = /^\d{1,15}(\.\d{1,4})?$/;
const REVEAL_SECONDS = 30;

/** A dialog that asks for a reason (≤ 500) before a deactivation or a reveal. */
export function ReasonDialog({
  open,
  title,
  body,
  confirmLabel,
  destructive,
  onClose,
  onConfirm,
}: {
  open: boolean;
  title: string;
  body?: string;
  confirmLabel: string;
  destructive?: boolean;
  onClose: () => void;
  onConfirm: (reason: string) => Promise<void> | void;
}) {
  const t = useT();
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) {
          setReason('');
          onClose();
        }
      }}
      title={title}
      {...(body === undefined ? {} : { description: body })}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            {t(m.detail.cancel)}
          </Button>
          <Button
            variant={destructive ? 'danger' : 'primary'}
            disabled={busy || reason.trim() === ''}
            onClick={() => {
              setBusy(true);
              void Promise.resolve(onConfirm(reason.trim())).finally(() => {
                setBusy(false);
                setReason('');
              });
            }}
          >
            {confirmLabel}
          </Button>
        </>
      }
    >
      <Labeled id="gift-card-reason" label={t(m.detail.reason)}>
        <Textarea
          id="gift-card-reason"
          maxLength={500}
          value={reason}
          onChange={(event) => {
            setReason(event.target.value);
          }}
        />
      </Labeled>
    </Dialog>
  );
}

/** "Deactivate" on the list: one reason for every selected card, refusals counted. */
export function DeactivateBulkDialog(props: BulkDialogProps) {
  const t = useT();
  const [result, setResult] = useState<string | null>(null);
  const ids = props.request.kind === 'ids' ? [...props.request.ids] : [];
  if (result !== null) {
    return (
      <Dialog
        open
        onOpenChange={() => {
          props.onDone();
        }}
        title={t(m.bulk.deactivateTitle, { count: props.count })}
        footer={<Button onClick={props.onDone}>{t(m.detail.confirm)}</Button>}
      >
        <p className="text-sm">{result}</p>
      </Dialog>
    );
  }
  return (
    <ReasonDialog
      open
      title={t(m.bulk.deactivateTitle, { count: props.count })}
      confirmLabel={t(m.bulk.deactivate)}
      destructive
      onClose={props.onClose}
      onConfirm={async (reason) => {
        const done = await callOperation(props.api, giftCardBulkDeactivate, { ids, reason });
        const ok = done.results.filter((item) => item.ok).length;
        setResult(t(m.bulk.done, { ok: String(ok), failed: String(done.results.length - ok) }));
      }}
    />
  );
}

type Mode = 'add' | 'subtract' | 'set';

/** §12.9 adjust balance: add, subtract or set, with the new balance previewed. */
export function AdjustBalanceDialog({
  card,
  open,
  onClose,
  onSave,
}: {
  card: GiftCard;
  open: boolean;
  onClose: () => void;
  onSave: (input: { delta?: string; new_balance?: string; reason: string }) => Promise<void>;
}) {
  const t = useT();
  const format = useFormat();
  const [mode, setMode] = useState<Mode>('add');
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const valid = MONEY.test(amount);
  const current = Number(card.current_balance);
  const next = !valid
    ? null
    : mode === 'set'
      ? Number(amount)
      : current + (mode === 'add' ? 1 : -1) * Number(amount);
  const negative = next !== null && next < 0;
  return (
    <Dialog
      open={open}
      onOpenChange={(value) => {
        if (!value) onClose();
      }}
      title={t(m.adjust.title)}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            {t(m.detail.cancel)}
          </Button>
          <Button
            disabled={busy || !valid || negative || reason.trim() === ''}
            onClick={() => {
              setBusy(true);
              const input =
                mode === 'set'
                  ? { new_balance: amount, reason: reason.trim() }
                  : { delta: `${mode === 'subtract' ? '-' : ''}${amount}`, reason: reason.trim() };
              void onSave(input).finally(() => {
                setBusy(false);
              });
            }}
          >
            {t(m.adjust.save)}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <RadioGroup
          value={mode}
          onValueChange={(value) => {
            setMode(value as Mode);
          }}
          className="flex-row gap-4"
          aria-label={t(m.adjust.title)}
        >
          {(['add', 'subtract', 'set'] as const).map((value) => (
            <label key={value} className="flex items-center gap-2 text-sm">
              <RadioGroupItem value={value} />
              {t(m.adjust[value])}
            </label>
          ))}
        </RadioGroup>
        <Labeled id="gift-card-adjust-amount" label={t(m.fields.amount)}>
          <Input
            id="gift-card-adjust-amount"
            inputMode="decimal"
            value={amount}
            aria-invalid={amount !== '' && !valid}
            onChange={(event) => {
              setAmount(event.target.value.replace(',', '.'));
            }}
          />
        </Labeled>
        {next === null ? null : negative ? (
          <p role="alert" className="text-bad-fg text-sm">
            {t(m.adjust.negative)}
          </p>
        ) : (
          <p className="num text-muted-fg text-sm">
            {t(m.adjust.preview, { amount: format.money(next, card.currency) })}
          </p>
        )}
        <Labeled id="gift-card-adjust-reason" label={t(m.detail.reason)}>
          <Textarea
            id="gift-card-adjust-reason"
            maxLength={500}
            value={reason}
            onChange={(event) => {
              setReason(event.target.value);
            }}
          />
        </Labeled>
      </div>
    </Dialog>
  );
}

/** The revealed code for 30 seconds with a copy button (§12.9). */
export function RevealedCode({ code, onExpire }: { code: string; onExpire: () => void }) {
  const t = useT();
  useEffect(() => {
    const timer = window.setTimeout(onExpire, REVEAL_SECONDS * 1000);
    return () => {
      window.clearTimeout(timer);
    };
  }, [onExpire]);
  return (
    <span className="flex items-center gap-2">
      <span className="num font-mono text-base">{code}</span>
      <Button
        size="sm"
        variant="secondary"
        onClick={() => {
          void navigator.clipboard.writeText(code);
        }}
      >
        {t(m.detail.copy)}
      </Button>
    </span>
  );
}

/** The first error of a failed call as one line. */
export function problemOf(error: unknown, fallback: string): string {
  const first = error instanceof ApiRequestError ? error.body?.errors[0] : undefined;
  return first ? `${first.field ? `${first.field}: ` : ''}${first.message}` : fallback;
}
