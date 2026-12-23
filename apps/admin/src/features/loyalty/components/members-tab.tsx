import { callOperation } from '@commerce/api-client';
import {
  LOYALTY_MEMBER_STATUS_VALUES,
  loyaltyMemberEnroll,
  loyaltyMemberOptOut,
  loyaltyMemberReactivate,
  loyaltyMemberSuspend,
  type LoyaltyMember,
  type LoyaltyProgram,
} from '@commerce/contracts';
import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter } from '@tanstack/react-router';
import { useState, type SubmitEvent } from 'react';
import { useFormat, useT } from '../../../shared/i18n';
import {
  Button,
  ConfirmDialog,
  Dialog,
  Input,
  Select,
  StatusBadge,
  useToast,
  type StatusTone,
} from '../../../shared/ui';
import { loyaltyMembersQuery, type LoyaltyMemberStatus } from '../api/queries';
import { loyaltyMessages } from '../lib/messages';
import { problemOf } from '../lib/problem';
import { AdjustPointsDialog, LedgerDialog } from './points-dialogs';

const m = loyaltyMessages;
const ALL = 'all';
const TONE: Record<LoyaltyMemberStatus, StatusTone> = {
  active: 'ok',
  suspended: 'warn',
  opted_out: 'neutral',
  closed: 'neutral',
};

function customerLabel(member: LoyaltyMember): string {
  if (member.customer === null) return member.customer_id;
  const name = [member.customer.first_name, member.customer.last_name].filter(Boolean).join(' ');
  return name === '' ? member.customer.email : `${name} · ${member.customer.email}`;
}

/** F20 §12.3 members: balances, status, suspend / reactivate / opt out, admin enrollment. */
export function MembersTab({
  environmentId,
  program,
  canWrite,
  canAdjust,
  canSeePeople,
}: {
  environmentId: string;
  program: LoyaltyProgram;
  canWrite: boolean;
  canAdjust: boolean;
  canSeePeople: boolean;
}) {
  const t = useT();
  const format = useFormat();
  const { show } = useToast();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { api } = router.options.context;
  const client = { ...api, environmentId };
  const [status, setStatus] = useState<LoyaltyMemberStatus | null>(null);
  const [suspending, setSuspending] = useState<LoyaltyMember | null>(null);
  const [optingOut, setOptingOut] = useState<LoyaltyMember | null>(null);
  const [enrolling, setEnrolling] = useState(false);
  const [adjusting, setAdjusting] = useState<LoyaltyMember | null>(null);
  const [history, setHistory] = useState<LoyaltyMember | null>(null);
  const members = useInfiniteQuery(loyaltyMembersQuery(api, environmentId, status));
  const rows = members.data?.pages.flatMap((page) => page.items) ?? [];

  const change = async (action: () => Promise<unknown>) => {
    try {
      await action();
      show({ message: t(m.members.changed) });
      await queryClient.invalidateQueries();
    } catch (error) {
      show({ message: problemOf(error).message ?? t(m.failed) });
    }
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-3">
        <div className="w-44">
          <Select
            aria-label={t(m.members.statusFilter)}
            value={status ?? ALL}
            onValueChange={(value) => {
              setStatus(value === ALL ? null : (value as LoyaltyMemberStatus));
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
        {canWrite && program.status !== 'archived' ? (
          <Button
            onClick={() => {
              setEnrolling(true);
            }}
          >
            {t(m.members.enroll)}
          </Button>
        ) : null}
      </div>
      {canSeePeople ? null : <p className="text-muted-fg text-xs">{t(m.members.personalData)}</p>}
      {members.isPending ? null : rows.length === 0 ? (
        <p className="text-muted-fg text-sm">
          {program.enrollment_mode === 'automatic' ? t(m.members.empty) : t(m.members.emptyOptIn)}
        </p>
      ) : (
        <table className="w-full text-sm" data-testid="loyalty-members">
          <thead>
            <tr className="text-muted-fg text-left">
              <th className="py-1 font-normal">{t(m.members.column.customer)}</th>
              <th className="py-1 font-normal">{t(m.members.column.status)}</th>
              <th className="py-1 text-right font-normal">{t(m.members.column.available)}</th>
              <th className="py-1 text-right font-normal">{t(m.members.column.pending)}</th>
              <th className="py-1 text-right font-normal">{t(m.members.column.lifetime)}</th>
              <th className="py-1 font-normal">{t(m.members.column.enrolled)}</th>
              <th className="py-1 font-normal" />
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.id} className="border-border border-t">
                <td className="py-1.5">{customerLabel(row)}</td>
                <td className="py-1.5">
                  <StatusBadge tone={TONE[row.status]}>
                    {t(m.overview.memberStatus[row.status])}
                  </StatusBadge>
                </td>
                <td className="num py-1.5 text-right">{format.number(row.balance_available)}</td>
                <td className="num py-1.5 text-right">{format.number(row.balance_pending)}</td>
                <td className="num py-1.5 text-right">
                  {format.number(row.lifetime_points_earned)}
                </td>
                <td className="py-1.5">{format.dateTime(row.enrolled_at)}</td>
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
      <ConfirmDialog
        open={optingOut !== null}
        onOpenChange={(open) => {
          if (!open) setOptingOut(null);
        }}
        title={t(m.members.optOutTitle)}
        body={t(m.members.optOutBody)}
        confirmLabel={t(m.members.optOut)}
        destructive
        onConfirm={() => {
          const id = optingOut?.id;
          setOptingOut(null);
          if (id !== undefined) {
            void change(() => callOperation(client, loyaltyMemberOptOut, { id }));
          }
        }}
      />
      {adjusting === null ? null : (
        <AdjustPointsDialog
          environmentId={environmentId}
          member={adjusting}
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

function SuspendDialog({
  onClose,
  onSubmit,
}: {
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
      title={t(m.members.suspendTitle)}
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
