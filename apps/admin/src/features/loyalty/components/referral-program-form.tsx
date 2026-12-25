import { callOperation, type ApiClientOptions } from '@commerce/api-client';
import {
  referralProgramCreate,
  referralProgramUpdate,
  voucherList,
  type ReferralProgram,
} from '@commerce/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter } from '@tanstack/react-router';
import { useState, type ComponentProps, type ReactNode, type SubmitEvent } from 'react';
import { useT } from '../../../shared/i18n';
import { EntityPicker } from '../../../shared/inputs';
import { Button, Input, Select, Switch, Textarea, useToast } from '../../../shared/ui';
import { loyaltyMessages } from '../lib/messages';
import { problemOf } from '../lib/problem';
import {
  FRAUD_SIGNALS,
  referralBody,
  referralDraftOf,
  type ReferralDraft,
  type RewardDraft,
} from '../lib/referral-draft';
import { TranslationsLink } from './translations-link';

const m = loyaltyMessages;
const REWARD_TYPES = ['points', 'voucher', 'store_credit', 'none'] as const;
const CAP_PERIODS = ['month', 'year', 'lifetime'] as const;
type Client = ApiClientOptions & { environmentId: string };

function TextField({
  label,
  hint,
  onText,
  ...input
}: Omit<ComponentProps<typeof Input>, 'onChange'> & {
  label: string;
  hint?: string;
  onText: (text: string) => void;
}) {
  return (
    <label className="flex flex-col gap-1 text-sm">
      {label}
      <Input
        {...input}
        aria-label={label}
        onChange={(event) => {
          onText(event.target.value);
        }}
      />
      {hint ? <span className="text-muted-fg text-xs">{hint}</span> : null}
    </label>
  );
}

function Toggle({
  label,
  checked,
  disabled,
  onChange,
}: {
  label: string;
  checked: boolean;
  disabled: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <label className="flex items-center gap-2 text-sm">
      <Switch checked={checked} disabled={disabled} onCheckedChange={onChange} />
      {label}
    </label>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <fieldset className="border-border flex flex-col gap-3 rounded-lg border p-4">
      <legend className="px-1 text-sm font-medium">{title}</legend>
      {children}
    </fieldset>
  );
}

/** A running discount code campaign (F13 voucher) whose personal codes are the reward. */
function VoucherField({
  client,
  id,
  disabled,
  onChange,
}: {
  client: Client;
  id: string;
  disabled: boolean;
  onChange: (id: string) => void;
}) {
  const t = useT();
  const find = async (search: string, filter: Record<string, unknown>) =>
    (
      await callOperation(client, voucherList, {
        first: 20,
        ...(search === '' ? {} : { search }),
        filter: JSON.stringify(filter),
      })
    ).items;
  const chosen = useQuery({
    queryKey: ['loyalty-referral-voucher', client.environmentId, 'name', id],
    queryFn: () => find('', { id: { in: [id] } }),
    enabled: id !== '',
  });
  const label = t(m.referrals.field.voucher);
  return (
    <div className="flex flex-col gap-1 text-sm">
      <span>{label}</span>
      <EntityPicker
        label={label}
        disabled={disabled}
        value={id === '' ? [] : [{ id, label: chosen.data?.[0]?.name ?? id }]}
        queryKey={['loyalty-referral-voucher', client.environmentId]}
        search={async (search) =>
          (await find(search, { status: { in: ['active', 'scheduled'] } })).map((voucher) => ({
            id: voucher.id,
            label: voucher.name,
          }))
        }
        onChange={(options) => {
          onChange(options[0]?.id ?? '');
        }}
      />
      <span className="text-muted-fg text-xs">{t(m.referrals.field.voucherHint)}</span>
    </div>
  );
}

/** §12.9 reward editor: the type and its value, store credit per currency. */
function RewardFields({
  client,
  label,
  reward,
  currencies,
  disabled,
  onChange,
}: {
  client: Client;
  label: string;
  reward: RewardDraft;
  currencies: string[];
  disabled: boolean;
  onChange: (reward: RewardDraft) => void;
}) {
  const t = useT();
  const set = (patch: Partial<RewardDraft>) => {
    onChange({ ...reward, ...patch });
  };
  return (
    <Section title={label}>
      <div className="grid grid-cols-2 items-start gap-3">
        <label className="flex flex-col gap-1 text-sm">
          {t(m.referrals.field.rewardType)}
          <Select
            aria-label={`${label}: ${t(m.referrals.field.rewardType)}`}
            value={reward.type}
            disabled={disabled}
            onValueChange={(next) => {
              const type = REWARD_TYPES.find((entry) => entry === next);
              if (type) set({ type });
            }}
            options={REWARD_TYPES.map((value) => ({
              value,
              label: t(m.referrals.rewardType[value]),
            }))}
          />
        </label>
        {reward.type === 'points' ? (
          <TextField
            label={t(m.referrals.field.points)}
            required
            type="number"
            min={1}
            disabled={disabled}
            value={reward.points}
            onText={(points) => {
              set({ points });
            }}
          />
        ) : null}
        {reward.type === 'store_credit'
          ? currencies.map((currency) => (
              <TextField
                key={currency}
                label={t(m.referrals.field.amount, { currency })}
                inputMode="decimal"
                required={currencies.length === 1}
                disabled={disabled}
                value={reward.amounts[currency] ?? ''}
                onText={(amount) => {
                  set({ amounts: { ...reward.amounts, [currency]: amount } });
                }}
              />
            ))
          : null}
        {reward.type === 'voucher' ? (
          <>
            <VoucherField
              client={client}
              id={reward.voucherId}
              disabled={disabled}
              onChange={(voucherId) => {
                set({ voucherId });
              }}
            />
            <TextField
              label={t(m.referrals.field.validityDays)}
              required
              type="number"
              min={1}
              max={730}
              disabled={disabled}
              value={reward.validityDays}
              onText={(validityDays) => {
                set({ validityDays });
              }}
            />
          </>
        ) : null}
      </div>
    </Section>
  );
}

/** The program settings (F20 §12.9); creates the program when there is none. */
export function ReferralProgramForm({
  environmentId,
  currencies,
  program,
  canWrite,
}: {
  environmentId: string;
  currencies: string[];
  program: ReferralProgram | null;
  canWrite: boolean;
}) {
  const t = useT();
  const { show } = useToast();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { api } = router.options.context;
  const client = { ...api, environmentId };
  const [draft, setDraft] = useState(() => referralDraftOf(program));
  const [problem, setProblem] = useState<string | null>(null);
  const disabled = !canWrite;
  const set = (patch: Partial<ReferralDraft>) => {
    setDraft((current) => ({ ...current, ...patch }));
  };
  const f = m.referrals.field;

  const submit = async (event: SubmitEvent) => {
    event.preventDefault();
    setProblem(null);
    if ([draft.referrer, draft.referee].some((r) => r.type === 'voucher' && r.voucherId === '')) {
      setProblem(t(m.referrals.voucherRequired));
      return;
    }
    const body = referralBody(draft, program);
    try {
      if (program) {
        await callOperation(client, referralProgramUpdate, {
          ...body,
          expected_version: program.version,
        });
      } else {
        await callOperation(client, referralProgramCreate, body);
      }
      show({ message: t(m.referrals.saved) });
      await queryClient.invalidateQueries();
    } catch (error) {
      setProblem(problemOf(error).message ?? t(m.failed));
    }
  };

  return (
    <form
      className="flex max-w-2xl flex-col gap-4"
      data-testid="loyalty-referral-form"
      onSubmit={(event) => {
        void submit(event);
      }}
    >
      {program === null ? <p className="text-sm">{t(m.referrals.intro)}</p> : null}
      <RewardFields
        client={client}
        label={t(m.referrals.section.referrer)}
        reward={draft.referrer}
        currencies={currencies}
        disabled={disabled}
        onChange={(referrer) => {
          set({ referrer });
        }}
      />
      <RewardFields
        client={client}
        label={t(m.referrals.section.referee)}
        reward={draft.referee}
        currencies={currencies}
        disabled={disabled}
        onChange={(referee) => {
          set({ referee });
        }}
      />
      <Section title={t(m.referrals.section.rules)}>
        <div className="grid grid-cols-2 items-start gap-3">
          <label className="flex flex-col gap-1 text-sm">
            {t(f.timing)}
            <Select
              aria-label={t(f.timing)}
              value={draft.timing}
              disabled={disabled}
              onValueChange={(timing) => {
                set({ timing: timing === 'on_signup' ? 'on_signup' : 'on_qualification' });
              }}
              options={(['on_signup', 'on_qualification'] as const).map((value) => ({
                value,
                label: t(m.referrals.timing[value]),
              }))}
            />
          </label>
          <TextField
            label={t(f.days)}
            type="number"
            min={1}
            max={365}
            required
            disabled={disabled}
            value={draft.windowDays}
            onText={(windowDays) => {
              set({ windowDays });
            }}
          />
          {currencies.map((currency) => (
            <TextField
              key={currency}
              label={t(f.minOrder, { currency })}
              inputMode="decimal"
              disabled={disabled}
              value={draft.minOrder[currency] ?? ''}
              onText={(amount) => {
                set({ minOrder: { ...draft.minOrder, [currency]: amount } });
              }}
            />
          ))}
          <TextField
            label={t(f.cap)}
            type="number"
            min={1}
            disabled={disabled}
            value={draft.cap}
            onText={(cap) => {
              set({ cap });
            }}
          />
          {draft.cap.trim() === '' ? null : (
            <label className="flex flex-col gap-1 text-sm">
              {t(f.capPeriod)}
              <Select
                aria-label={t(f.capPeriod)}
                value={draft.capPeriod}
                disabled={disabled}
                onValueChange={(next) => {
                  set({ capPeriod: CAP_PERIODS.find((entry) => entry === next) ?? 'year' });
                }}
                options={CAP_PERIODS.map((value) => ({
                  value,
                  label: t(m.referrals.capPeriod[value]),
                }))}
              />
            </label>
          )}
        </div>
        <Toggle
          label={t(f.newCustomersOnly)}
          checked={draft.newCustomersOnly}
          disabled={disabled}
          onChange={(newCustomersOnly) => {
            set({ newCustomersOnly });
          }}
        />
        <Toggle
          label={t(f.waitForReturns)}
          checked={draft.waitForReturns}
          disabled={disabled}
          onChange={(waitForReturns) => {
            set({ waitForReturns });
          }}
        />
      </Section>
      <Section title={t(m.referrals.section.sharing)}>
        <div className="grid grid-cols-2 items-start gap-3">
          <TextField
            label={t(f.codePrefix)}
            maxLength={6}
            pattern="[A-Za-z0-9]*"
            disabled={disabled}
            value={draft.codePrefix}
            onText={(codePrefix) => {
              set({ codePrefix });
            }}
          />
          <TextField
            label={t(f.codeLength)}
            type="number"
            min={6}
            max={16}
            required
            disabled={disabled}
            value={draft.codeLength}
            onText={(codeLength) => {
              set({ codeLength });
            }}
          />
        </div>
        <TextField
          label={t(f.shareUrl)}
          hint={t(f.shareUrlHint)}
          required
          disabled={disabled}
          value={draft.shareUrl}
          onText={(shareUrl) => {
            set({ shareUrl });
          }}
        />
        <label className="flex flex-col gap-1 text-sm">
          {t(f.shareMessage)}
          <Textarea
            aria-label={t(f.shareMessage)}
            rows={2}
            maxLength={500}
            disabled={disabled}
            value={draft.shareMessage}
            onChange={(event) => {
              set({ shareMessage: event.target.value });
            }}
          />
        </label>
        <TextField
          label={t(f.termsUrl)}
          type="url"
          disabled={disabled}
          value={draft.termsUrl}
          onText={(termsUrl) => {
            set({ termsUrl });
          }}
        />
        <Toggle
          label={t(f.invites)}
          checked={draft.invites}
          disabled={disabled}
          onChange={(invites) => {
            set({ invites });
          }}
        />
        {program ? <TranslationsLink entityType="referral_program" entityId={program.id} /> : null}
      </Section>
      <Section title={t(m.referrals.section.fraud)}>
        <p className="text-muted-fg text-xs">{t(m.referrals.fraudHint)}</p>
        <div className="grid grid-cols-2 items-start gap-3">
          {FRAUD_SIGNALS.map((signal) => (
            <TextField
              key={signal}
              label={t(m.referrals.signal[signal])}
              type="number"
              min={0}
              max={100}
              required
              disabled={disabled}
              value={draft.weights[signal]}
              onText={(weight) => {
                set({ weights: { ...draft.weights, [signal]: weight } });
              }}
            />
          ))}
          <TextField
            label={t(f.perDay)}
            type="number"
            min={1}
            max={1000}
            required
            disabled={disabled}
            value={draft.perDay}
            onText={(perDay) => {
              set({ perDay });
            }}
          />
          <TextField
            label={t(f.holdAt)}
            type="number"
            min={0}
            max={100}
            required
            disabled={disabled}
            value={draft.holdAt}
            onText={(holdAt) => {
              set({ holdAt });
            }}
          />
          <TextField
            label={t(f.rejectAt)}
            type="number"
            min={0}
            max={100}
            required
            disabled={disabled}
            value={draft.rejectAt}
            onText={(rejectAt) => {
              set({ rejectAt });
            }}
          />
        </div>
        <Toggle
          label={t(f.autoReject)}
          checked={draft.autoReject}
          disabled={disabled}
          onChange={(autoReject) => {
            set({ autoReject });
          }}
        />
      </Section>
      {problem ? (
        <p role="alert" className="text-bad-fg text-sm">
          {problem}
        </p>
      ) : null}
      {canWrite ? (
        <div>
          <Button type="submit" variant="primary">
            {program ? t(m.referrals.save) : t(m.referrals.create)}
          </Button>
        </div>
      ) : null}
    </form>
  );
}
