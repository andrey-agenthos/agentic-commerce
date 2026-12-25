import { callOperation } from '@commerce/api-client';
import {
  REFERRAL_SOURCE_VALUES,
  REFERRAL_STATUS_VALUES,
  referralApprove,
  referralProgramActivate,
  referralProgramPause,
  type LoyaltyProgram,
  type Referral,
} from '@commerce/contracts';
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter } from '@tanstack/react-router';
import { useState } from 'react';
import { useFormat, useT } from '../../../shared/i18n';
import {
  Button,
  Checkbox,
  DatePicker,
  Select,
  Tabs,
  TabsList,
  TabsTrigger,
  useToast,
} from '../../../shared/ui';
import { referralProgramQuery, referralsQuery, type ReferralFilters } from '../api/queries';
import { loyaltyMessages } from '../lib/messages';
import { problemOf } from '../lib/problem';
import { ReferralCodes } from './referral-codes';
import {
  AddReferralDialog,
  personLabel,
  ReferralSheet,
  ReferralStatus,
  RejectReferralDialog,
} from './referral-dialogs';
import { ReferralProgramForm } from './referral-program-form';

const m = loyaltyMessages;
const ALL = 'all';
const SCORES = [20, 40, 60] as const;
const VIEWS = ['list', 'codes', 'settings'] as const;
type View = (typeof VIEWS)[number];

/**
 * F20 §12.9 referrals: the program with activate and pause, the referrals with the review queue,
 * the codes and the program settings.
 */
export function ReferralsTab({
  environmentId,
  program: loyalty,
  channels,
  canWrite,
  canReview,
  canSeePeople,
}: {
  environmentId: string;
  program: LoyaltyProgram;
  channels: { id: string; name: string }[];
  canWrite: boolean;
  canReview: boolean;
  canSeePeople: boolean;
}) {
  const t = useT();
  const { show } = useToast();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { api } = router.options.context;
  const client = { ...api, environmentId };
  const program = useQuery(referralProgramQuery(api, environmentId));
  const [view, setView] = useState<View>('list');

  const change = async (run: () => Promise<unknown>) => {
    try {
      await run();
      await queryClient.invalidateQueries();
    } catch (error) {
      show({ message: problemOf(error).message ?? t(m.failed) });
    }
  };

  if (program.isPending) return null;
  const current = program.data ?? null;
  const currencies = [
    ...new Set([loyalty.liability_currency, ...loyalty.channels.map((entry) => entry.currency)]),
  ];
  const form = (
    <ReferralProgramForm
      environmentId={environmentId}
      currencies={currencies}
      program={current}
      canWrite={canWrite}
    />
  );
  if (current === null) {
    return (
      <div data-testid="loyalty-referrals">
        {canWrite ? form : <p className="text-muted-fg text-sm">{t(m.referrals.none)}</p>}
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-5" data-testid="loyalty-referrals">
      <div className="flex flex-wrap items-center gap-3">
        <Tabs
          value={view}
          onValueChange={(next) => {
            setView(VIEWS.find((entry) => entry === next) ?? 'list');
          }}
        >
          <TabsList aria-label={t(m.referrals.title)}>
            {VIEWS.map((entry) => (
              <TabsTrigger key={entry} value={entry}>
                {t(m.referrals.view[entry])}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
        <span className="ml-auto text-sm">
          {t(m.referrals.statusLabel)} {t(m.referrals.status[current.status])}
        </span>
        {!canWrite ? null : current.status === 'active' ? (
          <Button
            onClick={() => {
              void change(() => callOperation(client, referralProgramPause, {}));
            }}
          >
            {t(m.referrals.pause)}
          </Button>
        ) : (
          <Button
            variant="primary"
            onClick={() => {
              void change(() => callOperation(client, referralProgramActivate, {}));
            }}
          >
            {t(m.referrals.activate)}
          </Button>
        )}
      </div>
      {view === 'settings' ? form : null}
      {view === 'codes' ? (
        <ReferralCodes environmentId={environmentId} canWrite={canWrite} canReview={canReview} />
      ) : null}
      {view === 'list' ? (
        <ReferralList
          environmentId={environmentId}
          channels={channels.filter((channel) =>
            loyalty.channels.some((entry) => entry.channel_id === channel.id),
          )}
          canReview={canReview}
          canAdd={canReview ? canSeePeople && current.status === 'active' : false}
          needsChannel={current.referee_reward.type === 'store_credit'}
        />
      ) : null}
    </div>
  );
}

function ReferralList({
  environmentId,
  channels,
  canReview,
  canAdd,
  needsChannel,
}: {
  environmentId: string;
  channels: { id: string; name: string }[];
  canReview: boolean;
  canAdd: boolean;
  needsChannel: boolean;
}) {
  const t = useT();
  const format = useFormat();
  const { show } = useToast();
  const queryClient = useQueryClient();
  const { api } = useRouter().options.context;
  const [filters, setFilters] = useState<ReferralFilters>({});
  const referrals = useInfiniteQuery(referralsQuery(api, environmentId, filters));
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [open, setOpen] = useState<Referral | null>(null);
  const [rejecting, setRejecting] = useState<Referral[] | null>(null);
  const [adding, setAdding] = useState(false);
  const rows = referrals.data?.pages.flatMap((page) => page.items) ?? [];
  const held = rows.filter((row) => row.status === 'on_hold');
  const chosen = held.filter((row) => selected.has(row.id));
  const f = m.referrals.filter;
  const update = (patch: ReferralFilters) => {
    setSelected(new Set());
    setFilters((current) => ({ ...current, ...patch }));
  };
  const toggle = (ids: string[], on: boolean) => {
    const next = new Set(selected);
    for (const id of ids) {
      if (on) next.add(id);
      else next.delete(id);
    }
    setSelected(next);
  };

  const approve = async (items: Referral[]) => {
    try {
      for (const item of items) {
        await callOperation({ ...api, environmentId }, referralApprove, { id: item.id });
      }
      setSelected(new Set());
      show({ message: t(m.referrals.approved) });
    } catch (error) {
      show({ message: problemOf(error).message ?? t(m.failed) });
    } finally {
      await queryClient.invalidateQueries();
    }
  };

  return (
    <section className="flex flex-col gap-3" data-testid="loyalty-referral-list">
      <div className="flex flex-wrap items-end gap-3">
        <div className="w-52">
          <Select
            aria-label={t(m.referrals.column.status)}
            value={filters.status ?? ALL}
            onValueChange={(value) => {
              update({ status: REFERRAL_STATUS_VALUES.find((entry) => entry === value) });
            }}
            options={[
              { value: ALL, label: t(f.allStatuses) },
              ...REFERRAL_STATUS_VALUES.map((value) => ({
                value,
                label: t(m.referrals.referralStatus[value]),
              })),
            ]}
          />
        </div>
        <div className="w-44">
          <Select
            aria-label={t(m.referrals.column.source)}
            value={filters.source ?? ALL}
            onValueChange={(value) => {
              update({ source: REFERRAL_SOURCE_VALUES.find((entry) => entry === value) });
            }}
            options={[
              { value: ALL, label: t(f.allSources) },
              ...REFERRAL_SOURCE_VALUES.map((value) => ({
                value,
                label: t(m.referrals.source[value]),
              })),
            ]}
          />
        </div>
        <div className="w-40">
          <Select
            aria-label={t(m.referrals.column.score)}
            value={filters.minScore === undefined ? ALL : String(filters.minScore)}
            onValueChange={(value) => {
              update({ minScore: value === ALL ? undefined : Number(value) });
            }}
            options={[
              { value: ALL, label: t(f.anyScore) },
              ...SCORES.map((score) => ({
                value: String(score),
                label: t(f.scoreFrom, { score }),
              })),
            ]}
          />
        </div>
        <div className="w-36">
          <DatePicker
            aria-label={t(f.from)}
            placeholder={t(f.from)}
            value={filters.from ?? ''}
            onChange={(value) => {
              update({ from: value === '' ? undefined : value });
            }}
          />
        </div>
        <div className="w-36">
          <DatePicker
            aria-label={t(f.to)}
            placeholder={t(f.to)}
            value={filters.to ?? ''}
            onChange={(value) => {
              update({ to: value === '' ? undefined : value });
            }}
          />
        </div>
        <label className="flex h-8 items-center gap-2 text-sm">
          <Checkbox
            checked={filters.riskiestFirst === true}
            onCheckedChange={(checked) => {
              update({ riskiestFirst: checked ? true : undefined });
            }}
          />
          {t(f.riskiestFirst)}
        </label>
        {canAdd ? (
          <Button
            className="ml-auto"
            onClick={() => {
              setAdding(true);
            }}
          >
            {t(m.referrals.add)}
          </Button>
        ) : null}
      </div>
      {chosen.length === 0 ? null : (
        <div className="flex items-center gap-2 text-sm">
          {t(m.referrals.selected, { count: chosen.length })}
          <Button
            onClick={() => {
              void approve(chosen);
            }}
          >
            {t(m.referrals.approveSelected)}
          </Button>
          <Button
            onClick={() => {
              setRejecting(chosen);
            }}
          >
            {t(m.referrals.rejectSelected)}
          </Button>
        </div>
      )}
      {referrals.isPending ? null : rows.length === 0 ? (
        <p className="text-muted-fg text-sm">{t(m.referrals.empty)}</p>
      ) : (
        <table className="w-full text-sm">
          <thead>
            <tr className="text-muted-fg text-left">
              {canReview ? (
                <th className="w-8 py-1">
                  {held.length === 0 ? null : (
                    <Checkbox
                      aria-label={t(m.referrals.selectHeld)}
                      checked={chosen.length === held.length}
                      onCheckedChange={(on) => {
                        toggle(
                          held.map((row) => row.id),
                          on,
                        );
                      }}
                    />
                  )}
                </th>
              ) : null}
              <th className="py-1 font-normal">{t(m.referrals.column.date)}</th>
              <th className="py-1 font-normal">{t(m.referrals.column.referrer)}</th>
              <th className="py-1 font-normal">{t(m.referrals.column.friend)}</th>
              <th className="py-1 font-normal">{t(m.referrals.column.code)}</th>
              <th className="py-1 font-normal">{t(m.referrals.column.source)}</th>
              <th className="py-1 text-right font-normal">{t(m.referrals.column.score)}</th>
              <th className="py-1 pl-4 font-normal">{t(m.referrals.column.status)}</th>
              <th className="py-1 font-normal" />
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.id} className="border-border border-t">
                {canReview ? (
                  <td className="py-1.5">
                    {row.status === 'on_hold' ? (
                      <Checkbox
                        aria-label={t(m.referrals.selectOne, { code: row.code })}
                        checked={selected.has(row.id)}
                        onCheckedChange={(on) => {
                          toggle([row.id], on);
                        }}
                      />
                    ) : null}
                  </td>
                ) : null}
                <td className="py-1.5">{format.dateTime(row.created_at)}</td>
                <td className="py-1.5">{personLabel(row.referrer, row.referrer_customer_id)}</td>
                <td className="py-1.5">{personLabel(row.referee, row.referee_email)}</td>
                <td className="py-1.5 font-mono">{row.code}</td>
                <td className="py-1.5">{t(m.referrals.source[row.source])}</td>
                <td className="num py-1.5 text-right">{format.number(row.fraud_score)}</td>
                <td className="py-1.5 pl-4">
                  <ReferralStatus referral={row} />
                </td>
                <td className="py-1.5 text-right">
                  <Button
                    onClick={() => {
                      setOpen(row);
                    }}
                  >
                    {t(m.referrals.details)}
                  </Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {referrals.hasNextPage ? (
        <div>
          <Button
            disabled={referrals.isFetchingNextPage}
            onClick={() => {
              void referrals.fetchNextPage();
            }}
          >
            {t(m.referrals.more)}
          </Button>
        </div>
      ) : null}
      {open === null ? null : (
        <ReferralSheet
          environmentId={environmentId}
          referral={open}
          canReview={canReview}
          onReject={() => {
            setRejecting([open]);
            setOpen(null);
          }}
          onClose={() => {
            setOpen(null);
          }}
        />
      )}
      {rejecting === null ? null : (
        <RejectReferralDialog
          environmentId={environmentId}
          referrals={rejecting}
          onClose={() => {
            setRejecting(null);
            setSelected(new Set());
          }}
        />
      )}
      {adding ? (
        <AddReferralDialog
          environmentId={environmentId}
          channels={channels}
          needsChannel={needsChannel}
          onClose={() => {
            setAdding(false);
          }}
        />
      ) : null}
    </section>
  );
}
