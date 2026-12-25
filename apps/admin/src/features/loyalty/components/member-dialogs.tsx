import type { LoyaltyTier } from '@commerce/contracts';
import { useState } from 'react';
import { useT } from '../../../shared/i18n';
import { Button, Checkbox, DatePicker, Dialog, Input, Select } from '../../../shared/ui';
import { loyaltyMessages } from '../lib/messages';
import { problemOf } from '../lib/problem';

const m = loyaltyMessages;
const isoDay = (date: Date) => date.toISOString().slice(0, 10);

/** BR-F20-43 set tier: an active tier locked until a day from today up to 3 years ahead. */
export function SetTierDialog({
  currentTierId,
  tiers,
  onClose,
  onSubmit,
}: {
  /** The tier not offered first; null for several members. */
  currentTierId: string | null;
  tiers: readonly LoyaltyTier[];
  onClose: () => void;
  onSubmit: (input: { tier_id: string; locked_until: string; note?: string }) => Promise<void>;
}) {
  const t = useT();
  const today = new Date();
  const latest = new Date(today);
  latest.setUTCFullYear(latest.getUTCFullYear() + 3);
  const inYear = new Date(today);
  inYear.setUTCFullYear(inYear.getUTCFullYear() + 1);
  const [tierId, setTierId] = useState(
    tiers.find((tier) => tier.id !== currentTierId && tier.status === 'active')?.id ?? '',
  );
  const [lockedUntil, setLockedUntil] = useState(isoDay(inYear));
  const [note, setNote] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const submit = async () => {
    setProblem(null);
    if (lockedUntil === '' || lockedUntil < isoDay(today) || lockedUntil > isoDay(latest)) {
      setProblem(t(m.setTier.badDate));
      return;
    }
    try {
      await onSubmit({
        tier_id: tierId,
        locked_until: lockedUntil,
        ...(note.trim() === '' ? {} : { note: note.trim() }),
      });
    } catch (error) {
      setProblem(problemOf(error).message ?? t(m.failed));
    }
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={t(m.setTier.title)}
      footer={
        <Button
          variant="primary"
          disabled={tierId === ''}
          onClick={() => {
            void submit();
          }}
        >
          {t(m.setTier.save)}
        </Button>
      }
    >
      <div className="flex flex-col gap-3" data-testid="loyalty-set-tier">
        <label className="flex flex-col gap-1 text-sm">
          {t(m.setTier.tier)}
          <Select
            aria-label={t(m.setTier.tier)}
            value={tierId}
            onValueChange={setTierId}
            options={tiers
              .filter((tier) => tier.status === 'active')
              .map((tier) => ({ value: tier.id, label: tier.name }))}
          />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          {t(m.setTier.lockedUntil)}
          <DatePicker
            aria-label={t(m.setTier.lockedUntil)}
            value={lockedUntil}
            onChange={setLockedUntil}
          />
        </label>
        <p className="text-muted-fg text-xs">{t(m.setTier.lockHint)}</p>
        <label className="flex flex-col gap-1 text-sm">
          {t(m.setTier.note)}
          <Input
            maxLength={500}
            value={note}
            onChange={(event) => {
              setNote(event.target.value);
            }}
          />
        </label>
        {problem === null ? null : (
          <p role="alert" className="text-bad-fg text-sm">
            {problem}
          </p>
        )}
      </div>
    </Dialog>
  );
}

/** §9.3 opt out: the points expire with it, or stay on the member. */
export function OptOutDialog({
  onClose,
  onSubmit,
}: {
  onClose: () => void;
  onSubmit: (expireBalance: boolean) => void;
}) {
  const t = useT();
  const [expire, setExpire] = useState(true);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={t(m.members.optOutTitle)}
      footer={
        <Button
          variant="danger"
          onClick={() => {
            onSubmit(expire);
          }}
        >
          {t(m.members.optOut)}
        </Button>
      }
    >
      <div className="flex flex-col gap-3 text-sm">
        <p>{t(m.members.optOutBody)}</p>
        <label className="flex items-center gap-2">
          <Checkbox checked={expire} onCheckedChange={setExpire} />
          {t(m.members.optOutExpire)}
        </label>
        {expire ? null : <p className="text-muted-fg text-xs">{t(m.members.optOutKeep)}</p>}
      </div>
    </Dialog>
  );
}

export function SuspendDialog({
  count = 1,
  onClose,
  onSubmit,
}: {
  count?: number;
  onClose: () => void;
  onSubmit: (reason: string) => void;
}) {
  const t = useT();
  const [reason, setReason] = useState('');
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={t(m.members.suspendTitle, { count })}
      footer={
        <Button
          variant="danger"
          disabled={reason.trim() === ''}
          onClick={() => {
            onSubmit(reason.trim());
          }}
        >
          {t(m.members.suspend)}
        </Button>
      }
    >
      <label className="flex flex-col gap-1 text-sm">
        {t(m.members.reason)}
        <Input
          required
          value={reason}
          onChange={(event) => {
            setReason(event.target.value);
          }}
        />
      </label>
    </Dialog>
  );
}
