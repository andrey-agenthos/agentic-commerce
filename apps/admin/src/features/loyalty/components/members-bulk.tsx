import { callOperation } from '@commerce/api-client';
import {
  loyaltyMemberSetTier,
  loyaltyMemberSuspend,
  type LoyaltyMember,
  type LoyaltyTier,
} from '@commerce/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { useRouter } from '@tanstack/react-router';
import { useState } from 'react';
import { downloadCsv } from '../../../shared/csv';
import { useT } from '../../../shared/i18n';
import { Button, useToast } from '../../../shared/ui';
import { membersCsv } from '../lib/members-csv';
import { loyaltyMessages } from '../lib/messages';
import { problemOf } from '../lib/problem';
import { customerLabel } from '../lib/customer-label';
import { SetTierDialog, SuspendDialog } from './member-dialogs';
import { AdjustPointsDialog, type Refused } from './points-dialogs';

const m = loyaltyMessages;
type Action = 'adjust' | 'tier' | 'suspend' | null;

/**
 * F20 §12.3 bulk actions of the selected members. Points go in packs through `adjust_bulk`, tier
 * and suspension member by member; who was refused is listed, the others are done.
 */
export function MembersBulk({
  environmentId,
  selected,
  tiers,
  pointsName,
  canWrite,
  canAdjust,
  canExport,
  onClear,
}: {
  environmentId: string;
  selected: readonly LoyaltyMember[];
  tiers: readonly LoyaltyTier[];
  pointsName: string;
  canWrite: boolean;
  canAdjust: boolean;
  canExport: boolean;
  onClear: () => void;
}) {
  const t = useT();
  const { show } = useToast();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { api } = router.options.context;
  const client = { ...api, environmentId };
  const [action, setAction] = useState<Action>(null);
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState<Refused[]>([]);

  const finish = (left: Refused[], total: number) => {
    setAction(null);
    setRefused(left);
    if (total > left.length) {
      show({ message: t(m.bulk.done, { count: total - left.length }) });
    }
    onClear();
  };
  const each = async (change: (member: LoyaltyMember) => Promise<unknown>) => {
    const members = selected;
    const left: Refused[] = [];
    setAction(null);
    setBusy(true);
    for (const member of members) {
      try {
        await change(member);
      } catch (error) {
        left.push({ member, code: problemOf(error).code ?? '' });
      }
    }
    await queryClient.invalidateQueries();
    setBusy(false);
    finish(left, members.length);
  };
  const reasonOf = (code: string) =>
    code === 'LOYALTY_INSUFFICIENT_POINTS'
      ? t(m.bulk.reason.insufficient)
      : code === 'LOYALTY_MEMBER_SUSPENDED' || code === 'STATE_TRANSITION'
        ? t(m.bulk.reason.status)
        : t(m.bulk.reason.other);
  const [first, ...rest] = selected;

  return (
    <>
      {first === undefined ? null : (
        <div
          className="border-border bg-panel flex flex-wrap items-center gap-2 rounded-lg border px-3 py-2"
          data-testid="loyalty-bulk"
        >
          <span className="text-sm font-medium">
            {t(m.bulk.selected, { count: selected.length })}
          </span>
          {canAdjust ? (
            <Button
              disabled={busy}
              onClick={() => {
                setAction('adjust');
              }}
            >
              {t(m.members.adjust)}
            </Button>
          ) : null}
          {canWrite && tiers.some((tier) => tier.status === 'active') ? (
            <Button
              disabled={busy}
              onClick={() => {
                setAction('tier');
              }}
            >
              {t(m.member.setTier)}
            </Button>
          ) : null}
          {canWrite ? (
            <Button
              disabled={busy}
              onClick={() => {
                setAction('suspend');
              }}
            >
              {t(m.members.suspend)}
            </Button>
          ) : null}
          {canExport ? (
            <Button
              disabled={busy}
              onClick={() => {
                downloadCsv('loyalty-members.csv', membersCsv(selected, tiers, t));
              }}
            >
              {t(m.bulk.exportSelected)}
            </Button>
          ) : null}
          <Button variant="ghost" disabled={busy} onClick={onClear}>
            {t(m.bulk.clear)}
          </Button>
        </div>
      )}
      {refused.length === 0 ? null : (
        <div
          role="alert"
          className="border-border flex items-start justify-between gap-3 rounded-lg border p-3 text-sm"
          data-testid="loyalty-bulk-refused"
        >
          <div>
            <p className="font-medium">{t(m.bulk.refused, { count: refused.length })}</p>
            <ul className="text-muted-fg">
              {refused.map((entry) => (
                <li key={entry.member.id}>
                  {t(m.bulk.refusedRow, {
                    name: customerLabel(entry.member),
                    reason: reasonOf(entry.code),
                  })}
                </li>
              ))}
            </ul>
          </div>
          <Button
            variant="ghost"
            onClick={() => {
              setRefused([]);
            }}
          >
            {t(m.bulk.dismiss)}
          </Button>
        </div>
      )}
      {action === 'adjust' && first !== undefined ? (
        <AdjustPointsDialog
          environmentId={environmentId}
          members={[first, ...rest]}
          pointsName={pointsName}
          onClose={() => {
            setAction(null);
          }}
          onBulkDone={(left) => {
            finish(left, selected.length);
          }}
        />
      ) : null}
      {action === 'tier' ? (
        <SetTierDialog
          currentTierId={null}
          tiers={tiers}
          onClose={() => {
            setAction(null);
          }}
          onSubmit={(input) =>
            each((member) =>
              callOperation(client, loyaltyMemberSetTier, { id: member.id, ...input }),
            )
          }
        />
      ) : null}
      {action === 'suspend' ? (
        <SuspendDialog
          count={selected.length}
          onClose={() => {
            setAction(null);
          }}
          onSubmit={(reason) => {
            void each((member) =>
              callOperation(client, loyaltyMemberSuspend, { id: member.id, reason }),
            );
          }}
        />
      ) : null}
    </>
  );
}
