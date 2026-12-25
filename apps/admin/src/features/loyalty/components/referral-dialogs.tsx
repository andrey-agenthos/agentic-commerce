import { callOperation, type ApiClientOptions } from '@commerce/api-client';
import {
  customerList,
  referralApprove,
  referralCodeSetVanity,
  referralCreateManual,
  referralReject,
  type Referral,
  type ReferralReward,
} from '@commerce/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { getRouteApi, Link, useRouter } from '@tanstack/react-router';
import { useState, type ReactNode, type SubmitEvent } from 'react';
import { useFormat, useT } from '../../../shared/i18n';
import { EntityPicker, type PickerOption } from '../../../shared/inputs';
import {
  Button,
  Checkbox,
  Dialog,
  Input,
  Select,
  Sheet,
  StatusBadge,
  Textarea,
  useToast,
  type StatusTone,
} from '../../../shared/ui';
import { loyaltyMessages } from '../lib/messages';
import { problemOf } from '../lib/problem';
import { FRAUD_SIGNALS } from '../lib/referral-draft';

const m = loyaltyMessages;
const storeRoute = getRouteApi('/$orgSlug/$storeSlug/$envSlug');
const OPEN = ['pending', 'awaiting_qualification', 'on_hold', 'qualified'];
const TONE: Record<Referral['status'], StatusTone> = {
  pending: 'neutral',
  awaiting_qualification: 'neutral',
  on_hold: 'warn',
  qualified: 'ok',
  rewarded: 'ok',
  rejected: 'bad',
  expired: 'neutral',
};

type Person = Referral['referrer'];

/** Name and e-mail, or the id without `customers:read`. */
export function personLabel(person: Person, fallback: string | null): string {
  if (!person) return fallback ?? '—';
  const name = [person.first_name, person.last_name].filter(Boolean).join(' ');
  return name === '' ? person.email : `${name} · ${person.email}`;
}

export function ReferralStatus({ referral }: { referral: Referral }) {
  const t = useT();
  return (
    <StatusBadge tone={TONE[referral.status]}>
      {t(m.referrals.referralStatus[referral.status])}
      {referral.rejected_reason ? ` · ${t(m.referrals.reason[referral.rejected_reason])}` : ''}
    </StatusBadge>
  );
}

/** Saves, refreshes every list and closes; a refusal stays on the form. */
function useSubmit(onDone: () => void) {
  const t = useT();
  const { show } = useToast();
  const queryClient = useQueryClient();
  const [problem, setProblem] = useState<string | null>(null);
  const run = async (action: () => Promise<string>) => {
    setProblem(null);
    try {
      show({ message: await action() });
      await queryClient.invalidateQueries();
      onDone();
    } catch (error) {
      setProblem(problemOf(error).message ?? t(m.failed));
    }
  };
  return { problem, run };
}

function Problem({ text }: { text: string | null }) {
  return text === null ? null : (
    <p role="alert" className="text-bad-fg text-sm">
      {text}
    </p>
  );
}

/** Rejecting asks why, and whether the friend's unused welcome code stops working (§12.9). */
export function RejectReferralDialog({
  environmentId,
  referrals,
  onClose,
}: {
  environmentId: string;
  referrals: Referral[];
  onClose: () => void;
}) {
  const t = useT();
  const { api } = useRouter().options.context;
  const [reason, setReason] = useState<'manual' | 'fraud'>('fraud');
  const [note, setNote] = useState('');
  const [revoke, setRevoke] = useState(false);
  const { problem, run } = useSubmit(onClose);
  const hasCode = referrals.some((referral) => referral.referee_voucher_code_id !== null);
  const submit = (event: SubmitEvent) => {
    event.preventDefault();
    void run(async () => {
      let kept = false;
      for (const referral of referrals) {
        const revokeCode = revoke && referral.referee_voucher_code_id !== null;
        const result = await callOperation({ ...api, environmentId }, referralReject, {
          id: referral.id,
          reason,
          ...(note.trim() === '' ? {} : { note: note.trim() }),
          ...(revokeCode ? { revoke_referee_voucher: true } : {}),
        });
        kept ||= revokeCode && !result.referee_voucher_revoked;
      }
      return t(kept ? m.referrals.rejectedCodeUsed : m.referrals.rejected);
    });
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={t(m.referrals.rejectTitle, { count: referrals.length })}
    >
      <form className="flex flex-col gap-3" data-testid="loyalty-referral-reject" onSubmit={submit}>
        <p className="text-sm">{t(m.referrals.rejectBody)}</p>
        <label className="flex flex-col gap-1 text-sm">
          {t(m.referrals.rejectReason)}
          <Select
            aria-label={t(m.referrals.rejectReason)}
            value={reason}
            onValueChange={(next) => {
              setReason(next === 'fraud' ? 'fraud' : 'manual');
            }}
            options={(['fraud', 'manual'] as const).map((value) => ({
              value,
              label: t(m.referrals.rejectReasons[value]),
            }))}
          />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          {t(m.referrals.note)}
          <Textarea
            aria-label={t(m.referrals.note)}
            rows={2}
            maxLength={1000}
            value={note}
            onChange={(event) => {
              setNote(event.target.value);
            }}
          />
        </label>
        {hasCode ? (
          <label className="flex items-center gap-2 text-sm">
            <Checkbox checked={revoke} onCheckedChange={setRevoke} />
            {t(m.referrals.revoke)}
          </label>
        ) : null}
        <Problem text={problem} />
        <div className="flex justify-end">
          <Button type="submit" variant="danger">
            {t(m.referrals.reject)}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex justify-between gap-4 py-1 text-sm">
      <dt className="text-muted-fg">{label}</dt>
      <dd className="text-right">{children}</dd>
    </div>
  );
}

/** §12.9 detail and review: both people, signals, the order, dates and rewards. */
export function ReferralSheet({
  environmentId,
  referral,
  canReview,
  onReject,
  onClose,
}: {
  environmentId: string;
  referral: Referral;
  canReview: boolean;
  onReject: () => void;
  onClose: () => void;
}) {
  const t = useT();
  const format = useFormat();
  const params = storeRoute.useParams();
  const { api } = useRouter().options.context;
  const { problem, run } = useSubmit(onClose);
  const d = m.referrals.detail;
  const date = (value: string | null) => (value ? format.dateTime(value) : '—');
  const rewardText = (reward: ReferralReward | null, credit: Referral['referrer_store_credit']) => {
    if (reward === null) return '—';
    if (reward.type === 'points') {
      return t(m.referrals.rewardPoints, { points: format.number(reward.points) });
    }
    if (reward.type === 'store_credit' && credit) {
      return format.money(credit.amount, credit.currency);
    }
    return t(m.referrals.rewardType[reward.type]);
  };
  const person = (value: Person, id: string | null) =>
    value && id ? (
      <Link
        className="text-accent-fg hover:underline"
        to="/$orgSlug/$storeSlug/$envSlug/customers/$customerId"
        params={{ ...params, customerId: id }}
      >
        {personLabel(value, id)}
      </Link>
    ) : (
      personLabel(value, id)
    );
  return (
    <Sheet
      open
      size="md"
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={t(d.title)}
      footer={
        canReview && OPEN.includes(referral.status) ? (
          <>
            <Button onClick={onReject}>{t(m.referrals.reject)}</Button>
            {referral.status === 'on_hold' ? (
              <Button
                variant="primary"
                onClick={() => {
                  void run(async () => {
                    await callOperation({ ...api, environmentId }, referralApprove, {
                      id: referral.id,
                    });
                    return t(m.referrals.approved);
                  });
                }}
              >
                {t(m.referrals.approve)}
              </Button>
            ) : null}
          </>
        ) : undefined
      }
    >
      <div className="flex flex-col gap-5" data-testid="loyalty-referral-detail">
        <dl className="divide-border divide-y">
          <Row label={t(m.referrals.column.status)}>
            <ReferralStatus referral={referral} />
          </Row>
          <Row label={t(m.referrals.column.referrer)}>
            {person(referral.referrer, referral.referrer_customer_id)}
          </Row>
          <Row label={t(m.referrals.column.friend)}>
            {person(referral.referee, referral.referee_customer_id ?? referral.referee_email)}
          </Row>
          <Row label={t(m.referrals.column.code)}>
            <span className="font-mono">{referral.code}</span>
          </Row>
          <Row label={t(m.referrals.column.source)}>{t(m.referrals.source[referral.source])}</Row>
          <Row label={t(d.order)}>
            {referral.qualifying_order_id ? (
              <Link
                className="text-accent-fg hover:underline"
                to="/$orgSlug/$storeSlug/$envSlug/orders/$orderId"
                params={{ ...params, orderId: referral.qualifying_order_id }}
              >
                {t(d.openOrder)}
              </Link>
            ) : (
              '—'
            )}
          </Row>
          <Row label={t(d.created)}>{date(referral.created_at)}</Row>
          <Row label={t(d.qualifiesAt)}>{date(referral.qualifies_at)}</Row>
          <Row label={t(d.rewardedAt)}>{date(referral.rewarded_at)}</Row>
          <Row label={t(d.expiresAt)}>{date(referral.expires_at)}</Row>
          <Row label={t(m.referrals.section.referrer)}>
            {rewardText(referral.referrer_reward, referral.referrer_store_credit)}
          </Row>
          <Row label={t(m.referrals.section.referee)}>
            {rewardText(referral.referee_reward, referral.referee_store_credit)}
            {referral.referee_reward_issued_at ? ` · ${t(d.given)}` : ''}
          </Row>
          {referral.review_note ? (
            <Row label={t(m.referrals.note)}>{referral.review_note}</Row>
          ) : null}
        </dl>
        <section>
          <h3 className="text-sm font-medium">
            {t(d.score, { score: format.number(referral.fraud_score) })}
          </h3>
          {referral.fraud_signals.length === 0 ? (
            <p className="text-muted-fg text-sm">{t(d.noSignals)}</p>
          ) : (
            <ul className="text-sm">
              {referral.fraud_signals.map((entry) => {
                const known = FRAUD_SIGNALS.find((signal) => signal === entry.signal);
                return (
                  <li key={entry.signal} className="flex justify-between py-1">
                    <span>
                      {known ? t(m.referrals.signal[known]) : entry.signal}
                      {entry.detail ? ` (${entry.detail})` : ''}
                    </span>
                    <span className="num">
                      {t(d.signalPoints, { points: format.number(entry.weight) })}
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
        <Problem text={problem} />
      </div>
    </Sheet>
  );
}

/** Registered customers by name or e-mail. */
export function CustomerPicker({
  client,
  label,
  value,
  onChange,
}: {
  client: ApiClientOptions & { environmentId: string };
  label: string;
  value: PickerOption | null;
  onChange: (value: PickerOption | null) => void;
}) {
  return (
    <div className="flex flex-col gap-1 text-sm">
      <span>{label}</span>
      <EntityPicker
        label={label}
        value={value ? [value] : []}
        queryKey={['loyalty-referral-customers', client.environmentId]}
        search={async (search) =>
          (
            await callOperation(client, customerList, {
              first: 20,
              search,
              filter: JSON.stringify({ is_guest_profile: { eq: false } }),
            })
          ).items.map((customer) => ({
            id: customer.id,
            label: personLabel(
              {
                first_name: customer.first_name,
                last_name: customer.last_name,
                email: customer.email,
              },
              customer.id,
            ),
          }))
        }
        onChange={(options) => {
          onChange(options[0] ?? null);
        }}
      />
    </div>
  );
}

/** "Add a referral" for a friend who forgot the code. */
export function AddReferralDialog({
  environmentId,
  channels,
  needsChannel,
  onClose,
}: {
  environmentId: string;
  channels: { id: string; name: string }[];
  /** The welcome reward is store credit: the channel gives its currency. */
  needsChannel: boolean;
  onClose: () => void;
}) {
  const t = useT();
  const { api } = useRouter().options.context;
  const client = { ...api, environmentId };
  const [referrer, setReferrer] = useState<PickerOption | null>(null);
  const [friend, setFriend] = useState<PickerOption | null>(null);
  const [channel, setChannel] = useState(channels[0]?.id ?? '');
  const [trusted, setTrusted] = useState(true);
  const { problem, run } = useSubmit(onClose);
  const submit = (event: SubmitEvent) => {
    event.preventDefault();
    if (!referrer || !friend) return;
    void run(async () => {
      await callOperation(client, referralCreateManual, {
        referrer_customer_id: referrer.id,
        referee_customer_id: friend.id,
        ...(channel === '' ? {} : { channel_id: channel }),
        skip_fraud: trusted,
      });
      return t(m.referrals.added);
    });
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={t(m.referrals.add)}
    >
      <form className="flex flex-col gap-3" data-testid="loyalty-referral-add" onSubmit={submit}>
        <CustomerPicker
          client={client}
          label={t(m.referrals.column.referrer)}
          value={referrer}
          onChange={setReferrer}
        />
        <CustomerPicker
          client={client}
          label={t(m.referrals.column.friend)}
          value={friend}
          onChange={setFriend}
        />
        {needsChannel && channels.length > 1 ? (
          <label className="flex flex-col gap-1 text-sm">
            {t(m.referrals.channel)}
            <Select
              aria-label={t(m.referrals.channel)}
              value={channel}
              onValueChange={setChannel}
              options={channels.map((entry) => ({ value: entry.id, label: entry.name }))}
            />
          </label>
        ) : null}
        <label className="flex items-center gap-2 text-sm">
          <Checkbox checked={trusted} onCheckedChange={setTrusted} />
          {t(m.referrals.skipFraud)}
        </label>
        <Problem text={problem} />
        <div className="flex justify-end">
          <Button type="submit" variant="primary" disabled={!referrer || !friend}>
            {t(m.referrals.add)}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

/** Gives a referrer a readable code such as ANNA-FIT. */
export function VanityCodeDialog({
  environmentId,
  customer,
  onClose,
}: {
  environmentId: string;
  /** The referrer; null asks for one. */
  customer: PickerOption | null;
  onClose: () => void;
}) {
  const t = useT();
  const { api } = useRouter().options.context;
  const client = { ...api, environmentId };
  const [chosen, setChosen] = useState(customer);
  const [code, setCode] = useState('');
  const { problem, run } = useSubmit(onClose);
  const submit = (event: SubmitEvent) => {
    event.preventDefault();
    if (!chosen) return;
    void run(async () => {
      const saved = await callOperation(client, referralCodeSetVanity, {
        customer_id: chosen.id,
        code: code.trim(),
      });
      return t(m.referrals.codes.vanitySaved, { code: saved.code });
    });
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={t(m.referrals.codes.vanity)}
    >
      <form className="flex flex-col gap-3" data-testid="loyalty-vanity-code" onSubmit={submit}>
        {customer ? (
          <p className="text-sm">{customer.label}</p>
        ) : (
          <CustomerPicker
            client={client}
            label={t(m.referrals.column.referrer)}
            value={chosen}
            onChange={setChosen}
          />
        )}
        <label className="flex flex-col gap-1 text-sm">
          {t(m.referrals.column.code)}
          <Input
            aria-label={t(m.referrals.column.code)}
            required
            minLength={4}
            maxLength={32}
            pattern="[A-Za-z0-9\-]+"
            value={code}
            onChange={(event) => {
              setCode(event.target.value.toUpperCase());
            }}
          />
          <span className="text-muted-fg text-xs">{t(m.referrals.codes.vanityHint)}</span>
        </label>
        <Problem text={problem} />
        <div className="flex justify-end">
          <Button type="submit" variant="primary" disabled={!chosen}>
            {t(m.referrals.save)}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
