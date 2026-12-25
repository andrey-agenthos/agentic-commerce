import { callOperation } from '@commerce/api-client';
import {
  LOYALTY_MEMBER_STATUS_VALUES,
  loyaltyMemberEnroll,
  loyaltyMemberOptOut,
  loyaltyMemberReactivate,
  loyaltyMemberSuspend,
  type LoyaltyMember,
  type LoyaltyProgram,
  type LoyaltyTier,
} from '@commerce/contracts';
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import { getRouteApi, Link, useRouter } from '@tanstack/react-router';
import { useState, type SubmitEvent } from 'react';
import { downloadCsv } from '../../../shared/csv';
import { useFormat, useT } from '../../../shared/i18n';
import {
  Button,
  Checkbox,
  DatePicker,
  Dialog,
  Input,
  Select,
  StatusBadge,
  useToast,
  type StatusTone,
} from '../../../shared/ui';
import {
  loadMembersForExport,
  loyaltyMembersQuery,
  loyaltyTiersQuery,
  MEMBER_SORTS,
  type LoyaltyMemberStatus,
} from '../api/queries';
import { membersCsv } from '../lib/members-csv';
import { loyaltyMessages } from '../lib/messages';
import type { LoyaltySearch } from '../lib/search';
import { problemOf } from '../lib/problem';
import { customerLabel } from '../lib/customer-label';
import { OptOutDialog, SuspendDialog } from './member-dialogs';
import { MembersBulk } from './members-bulk';
import { AdjustPointsDialog, LedgerDialog } from './points-dialogs';

const m = loyaltyMessages;
const ALL = 'all';
const storeRoute = getRouteApi('/$orgSlug/$storeSlug/$envSlug');
const TONE: Record<LoyaltyMemberStatus, StatusTone> = {
  active: 'ok',
  suspended: 'warn',
  opted_out: 'neutral',
  closed: 'neutral',
};

export function TierChip({ tier }: { tier: LoyaltyTier | undefined }) {
  const t = useT();
  if (tier === undefined) return <span className="text-muted-fg">{t(m.overview.none)}</span>;
  return (
    <span className="inline-flex items-center gap-1.5">
      <span
        aria-hidden
        className="bg-border-strong inline-block size-2 rounded-full"
        style={tier.color_hex ? { backgroundColor: tier.color_hex } : {}}
      />
      {tier.name}
    </span>
  );
}

export type MemberFilterState = Omit<LoyaltySearch, 'tab'>;

function memberFiltersOf(search: LoyaltySearch): MemberFilterState {
  const rest: LoyaltySearch = { ...search };
  delete rest.tab;
  return rest;
}
const EXPIRING_CHOICES = [7, 30, 90] as const;
const ANY = 'any';

/** F20 §12.3 members: filters and sort in the URL, balances, tier, expiry and row actions. */
export function MembersTab({
  environmentId,
  program,
  filters,
  onFilters,
  canWrite,
  canAdjust,
  canExport,
  canSeePeople,
}: {
  environmentId: string;
  program: LoyaltyProgram;
  filters: LoyaltySearch;
  onFilters: (filters: MemberFilterState) => void;
  canWrite: boolean;
  canAdjust: boolean;
  canExport: boolean;
  canSeePeople: boolean;
}) {
  const t = useT();
  const format = useFormat();
  const { show } = useToast();
  const router = useRouter();
  const params = storeRoute.useParams();
  const queryClient = useQueryClient();
  const { api } = router.options.context;
  const client = { ...api, environmentId };
  const current = memberFiltersOf(filters);
  const [suspending, setSuspending] = useState<LoyaltyMember | null>(null);
  const [optingOut, setOptingOut] = useState<LoyaltyMember | null>(null);
  const [enrolling, setEnrolling] = useState(false);
  const [adjusting, setAdjusting] = useState<LoyaltyMember | null>(null);
  const [history, setHistory] = useState<LoyaltyMember | null>(null);
  const members = useInfiniteQuery(loyaltyMembersQuery(api, environmentId, current));
  const tiers = useQuery(loyaltyTiersQuery(api, environmentId));
  const tierOf = (id: string | null) => tiers.data?.find((tier) => tier.id === id);
  const rows = members.data?.pages.flatMap((page) => page.items) ?? [];
  const [selection, setSelection] = useState<ReadonlySet<string>>(new Set());
  const [exporting, setExporting] = useState(false);
  // Only rows still shown count: another filter or a change may take a member off the list.
  const selected = rows.filter((row) => selection.has(row.id));
  const select = (id: string, on: boolean) => {
    const next = new Set(selection);
    if (on) next.add(id);
    else next.delete(id);
    setSelection(next);
  };
  const selectable = canWrite || canAdjust || canExport;
  const filtered = Object.values(current).some((value) => value !== undefined);
  const update = (patch: Partial<MemberFilterState>) => {
    const next = { ...current, ...patch };
    onFilters(Object.fromEntries(Object.entries(next).filter(([, value]) => value !== undefined)));
  };
  // The typed filters follow the URL: a link, Back or Clear filters replaces what was typed.
  const urlText = {
    q: current.q ?? '',
    min: current.min === undefined ? '' : String(current.min),
    max: current.max === undefined ? '' : String(current.max),
  };
  const urlKey = `${urlText.q}|${urlText.min}|${urlText.max}`;
  const [text, setText] = useState(urlText);
  const [seenKey, setSeenKey] = useState(urlKey);
  if (seenKey !== urlKey) {
    setSeenKey(urlKey);
    setText(urlText);
  }
  const whole = (value: string) => {
    const number = Number(value);
    return value.trim() === '' || !Number.isInteger(number) ? undefined : number;
  };

  const change = async (action: () => Promise<unknown>) => {
    try {
      await action();
      show({ message: t(m.members.changed) });
      await queryClient.invalidateQueries();
    } catch (error) {
      show({ message: problemOf(error).message ?? t(m.failed) });
    }
  };

  const exportAll = async () => {
    setExporting(true);
    try {
      const found = await loadMembersForExport(api, environmentId, current);
      downloadCsv('loyalty-members.csv', membersCsv(found.members, tiers.data ?? [], t));
      if (found.capped) {
        show({ message: t(m.bulk.exportCapped, { count: format.number(found.members.length) }) });
      }
    } catch (error) {
      show({ message: problemOf(error).message ?? t(m.failed) });
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="flex flex-col gap-3">
      <form
        className="flex flex-wrap items-end gap-3"
        data-testid="loyalty-member-filters"
        onSubmit={(event) => {
          event.preventDefault();
          const q = text.q.trim();
          update({ q: q === '' ? undefined : q, min: whole(text.min), max: whole(text.max) });
        }}
      >
        {canSeePeople ? (
          <div className="w-56">
            <Input
              name="q"
              type="search"
              aria-label={t(m.filters.search)}
              placeholder={t(m.filters.search)}
              value={text.q}
              onChange={(event) => {
                setText({ ...text, q: event.target.value });
              }}
            />
          </div>
        ) : null}
        <div className="w-40">
          <Select
            aria-label={t(m.members.statusFilter)}
            value={current.status ?? ALL}
            onValueChange={(value) => {
              update({
                status: LOYALTY_MEMBER_STATUS_VALUES.find((entry) => entry === value),
              });
            }}
            options={[
              { value: ALL, label: t(m.members.all) },
              ...LOYALTY_MEMBER_STATUS_VALUES.map((value) => ({
                value,
                label: t(m.overview.memberStatus[value]),
              })),
            ]}
          />
        </div>
        {(tiers.data ?? []).length === 0 ? null : (
          <div className="w-40">
            <Select
              aria-label={t(m.filters.tier)}
              value={current.tier ?? ALL}
              onValueChange={(value) => {
                update({ tier: value === ALL ? undefined : value });
              }}
              options={[
                { value: ALL, label: t(m.filters.allTiers) },
                ...(tiers.data ?? []).map((tier) => ({ value: tier.id, label: tier.name })),
              ]}
            />
          </div>
        )}
        <div className="w-28">
          <Input
            name="min"
            inputMode="numeric"
            aria-label={t(m.filters.balanceMin)}
            placeholder={t(m.filters.balanceMin)}
            value={text.min}
            onChange={(event) => {
              setText({ ...text, min: event.target.value });
            }}
          />
        </div>
        <div className="w-28">
          <Input
            name="max"
            inputMode="numeric"
            aria-label={t(m.filters.balanceMax)}
            placeholder={t(m.filters.balanceMax)}
            value={text.max}
            onChange={(event) => {
              setText({ ...text, max: event.target.value });
            }}
          />
        </div>
        <div className="w-40">
          <Select
            aria-label={t(m.filters.expiring)}
            value={current.expiring === undefined ? ANY : String(current.expiring)}
            onValueChange={(value) => {
              update({ expiring: value === ANY ? undefined : Number(value) });
            }}
            options={[
              { value: ANY, label: t(m.filters.expiringAny) },
              ...EXPIRING_CHOICES.map((days) => ({
                value: String(days),
                label: t(m.filters.expiringWithin, { days }),
              })),
            ]}
          />
        </div>
        <div className="w-36">
          <DatePicker
            aria-label={t(m.filters.enrolledFrom)}
            placeholder={t(m.filters.enrolledFrom)}
            value={current.enrolledFrom ?? ''}
            onChange={(value) => {
              update({ enrolledFrom: value === '' ? undefined : value });
            }}
          />
        </div>
        <div className="w-36">
          <DatePicker
            aria-label={t(m.filters.enrolledTo)}
            placeholder={t(m.filters.enrolledTo)}
            value={current.enrolledTo ?? ''}
            onChange={(value) => {
              update({ enrolledTo: value === '' ? undefined : value });
            }}
          />
        </div>
        <div className="w-36">
          <DatePicker
            aria-label={t(m.filters.activeFrom)}
            placeholder={t(m.filters.activeFrom)}
            value={current.activeFrom ?? ''}
            onChange={(value) => {
              update({ activeFrom: value === '' ? undefined : value });
            }}
          />
        </div>
        <div className="w-36">
          <DatePicker
            aria-label={t(m.filters.activeTo)}
            placeholder={t(m.filters.activeTo)}
            value={current.activeTo ?? ''}
            onChange={(value) => {
              update({ activeTo: value === '' ? undefined : value });
            }}
          />
        </div>
        <label className="flex h-8 items-center gap-2 text-sm">
          <Checkbox
            checked={current.debt === true}
            onCheckedChange={(checked) => {
              update({ debt: checked ? true : undefined });
            }}
          />
          {t(m.filters.debt)}
        </label>
        <div className="w-48">
          <Select
            aria-label={t(m.filters.sort)}
            value={current.sort ?? 'newest'}
            onValueChange={(value) => {
              const sort = MEMBER_SORTS.find((entry) => entry === value);
              update({ sort: sort === 'newest' ? undefined : sort });
            }}
            options={MEMBER_SORTS.map((value) => ({
              value,
              label: t(m.filters.sortBy[value]),
            }))}
          />
        </div>
        <Button type="submit">{t(m.filters.apply)}</Button>
        {filtered ? (
          <Button
            variant="ghost"
            onClick={() => {
              onFilters({});
            }}
          >
            {t(m.filters.clear)}
          </Button>
        ) : null}
        {canWrite && program.status !== 'archived' ? (
          <Button
            onClick={() => {
              setEnrolling(true);
            }}
          >
            {t(m.members.enroll)}
          </Button>
        ) : null}
        {canExport && rows.length > 0 ? (
          <Button
            disabled={exporting}
            onClick={() => {
              void exportAll();
            }}
          >
            {t(m.bulk.exportAll)}
          </Button>
        ) : null}
      </form>
      <MembersBulk
        environmentId={environmentId}
        selected={selected}
        tiers={tiers.data ?? []}
        pointsName={program.points_name}
        canWrite={canWrite}
        canAdjust={canAdjust}
        canExport={canExport}
        onClear={() => {
          setSelection(new Set());
        }}
      />
      {canSeePeople ? null : <p className="text-muted-fg text-xs">{t(m.members.personalData)}</p>}
      {members.isPending ? null : rows.length === 0 ? (
        <p className="text-muted-fg text-sm">
          {filtered
            ? t(m.filters.noMatch)
            : program.enrollment_mode === 'automatic'
              ? t(m.members.empty)
              : t(m.members.emptyOptIn)}
        </p>
      ) : (
        <table className="w-full text-sm" data-testid="loyalty-members">
          <thead>
            <tr className="text-muted-fg text-left">
              {selectable ? (
                <th className="w-8 py-1">
                  <Checkbox
                    aria-label={t(m.bulk.selectAll)}
                    checked={selected.length === rows.length}
                    onCheckedChange={(on) => {
                      setSelection(new Set(on ? rows.map((row) => row.id) : []));
                    }}
                  />
                </th>
              ) : null}
              <th className="py-1 font-normal">{t(m.members.column.customer)}</th>
              <th className="py-1 font-normal">{t(m.members.column.status)}</th>
              <th className="py-1 font-normal">{t(m.memberColumn.tier)}</th>
              <th className="py-1 text-right font-normal">{t(m.members.column.available)}</th>
              <th className="py-1 text-right font-normal">{t(m.members.column.pending)}</th>
              <th className="py-1 text-right font-normal">{t(m.members.column.lifetime)}</th>
              <th className="py-1 font-normal">{t(m.memberColumn.nextExpiry)}</th>
              <th className="py-1 font-normal">{t(m.memberColumn.lastActivity)}</th>
              <th className="py-1 font-normal">{t(m.members.column.enrolled)}</th>
              <th className="py-1 font-normal" />
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.id} className="border-border border-t">
                {selectable ? (
                  <td className="py-1.5">
                    <Checkbox
                      aria-label={t(m.bulk.select, { name: customerLabel(row) })}
                      checked={selection.has(row.id)}
                      onCheckedChange={(on) => {
                        select(row.id, on);
                      }}
                    />
                  </td>
                ) : null}
                <td className="py-1.5">
                  <Link
                    to="/$orgSlug/$storeSlug/$envSlug/loyalty/members/$memberId"
                    params={{ ...params, memberId: row.id }}
                    className="hover:underline"
                  >
                    {customerLabel(row)}
                  </Link>
                </td>
                <td className="py-1.5">
                  <StatusBadge tone={TONE[row.status]}>
                    {t(m.overview.memberStatus[row.status])}
                  </StatusBadge>
                </td>
                <td className="py-1.5">
                  {row.tier_id === null ? (
                    <span className="text-muted-fg">{t(m.overview.none)}</span>
                  ) : (
                    <TierChip tier={tierOf(row.tier_id)} />
                  )}
                </td>
                <td className="num py-1.5 text-right">{format.number(row.balance_available)}</td>
                <td className="num py-1.5 text-right">{format.number(row.balance_pending)}</td>
                <td className="num py-1.5 text-right">
                  {format.number(row.lifetime_points_earned)}
                </td>
                <td className="num py-1.5">
                  {row.next_expiry_on === null || row.next_expiry_points === null
                    ? t(m.overview.none)
                    : t(m.memberColumn.expiryValue, {
                        points: format.number(row.next_expiry_points),
                        date: format.date(row.next_expiry_on),
                      })}
                </td>
                <td className="py-1.5">
                  {row.last_activity_at === null
                    ? t(m.overview.none)
                    : format.date(row.last_activity_at)}
                </td>
                <td className="py-1.5">{format.date(row.enrolled_at)}</td>
                <td className="flex justify-end gap-2 py-1.5">
                  <Button
                    variant="ghost"
                    onClick={() => {
                      setHistory(row);
                    }}
                  >
                    {t(m.members.history)}
                  </Button>
                  {canAdjust && (row.status === 'active' || row.status === 'suspended') ? (
                    <Button
                      onClick={() => {
                        setAdjusting(row);
                      }}
                    >
                      {t(m.members.adjust)}
                    </Button>
                  ) : null}
                  {canWrite && row.status === 'active' ? (
                    <>
                      <Button
                        onClick={() => {
                          setSuspending(row);
                        }}
                      >
                        {t(m.members.suspend)}
                      </Button>
                      <Button
                        onClick={() => {
                          setOptingOut(row);
                        }}
                      >
                        {t(m.members.optOut)}
                      </Button>
                    </>
                  ) : null}
                  {canWrite && row.status === 'suspended' ? (
                    <Button
                      onClick={() => {
                        void change(() =>
                          callOperation(client, loyaltyMemberReactivate, { id: row.id }),
                        );
                      }}
                    >
                      {t(m.members.reactivate)}
                    </Button>
                  ) : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {members.hasNextPage ? (
        <div>
          <Button
            onClick={() => {
              void members.fetchNextPage();
            }}
          >
            {t(m.members.loadMore)}
          </Button>
        </div>
      ) : null}
      {suspending === null ? null : (
        <SuspendDialog
          onClose={() => {
            setSuspending(null);
          }}
          onSubmit={(reason) => {
            const id = suspending.id;
            setSuspending(null);
            void change(() => callOperation(client, loyaltyMemberSuspend, { id, reason }));
          }}
        />
      )}
      {optingOut === null ? null : (
        <OptOutDialog
          onClose={() => {
            setOptingOut(null);
          }}
          onSubmit={(expireBalance) => {
            const id = optingOut.id;
            setOptingOut(null);
            void change(() =>
              callOperation(client, loyaltyMemberOptOut, { id, expire_balance: expireBalance }),
            );
          }}
        />
      )}
      {adjusting === null ? null : (
        <AdjustPointsDialog
          environmentId={environmentId}
          members={[adjusting]}
          pointsName={program.points_name}
          onClose={() => {
            setAdjusting(null);
          }}
        />
      )}
      {history === null ? null : (
        <LedgerDialog
          environmentId={environmentId}
          member={history}
          onClose={() => {
            setHistory(null);
          }}
        />
      )}
      {enrolling ? (
        <EnrollDialog
          onClose={() => {
            setEnrolling(false);
          }}
          onSubmit={async (customerId) => {
            await callOperation(client, loyaltyMemberEnroll, {
              customer_id: customerId,
              source: 'admin',
            });
            show({ message: t(m.members.enrolled) });
            await queryClient.invalidateQueries();
            setEnrolling(false);
          }}
        />
      ) : null}
    </div>
  );
}

function EnrollDialog({
  onClose,
  onSubmit,
}: {
  onClose: () => void;
  onSubmit: (customerId: string) => Promise<void>;
}) {
  const t = useT();
  const [customerId, setCustomerId] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const submit = async (event: SubmitEvent) => {
    event.preventDefault();
    setProblem(null);
    try {
      await onSubmit(customerId.trim());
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
      title={t(m.members.enrollTitle)}
    >
      <form
        className="flex flex-col gap-3"
        onSubmit={(event) => {
          void submit(event);
        }}
      >
        <label className="flex flex-col gap-1 text-sm">
          {t(m.members.customerId)}
          <Input
            required
            value={customerId}
            onChange={(event) => {
              setCustomerId(event.target.value);
            }}
          />
        </label>
        {problem === null ? null : (
          <p role="alert" className="text-bad-fg text-sm">
            {problem}
          </p>
        )}
        <div className="flex justify-end">
          <Button type="submit" variant="primary">
            {t(m.members.enroll)}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
