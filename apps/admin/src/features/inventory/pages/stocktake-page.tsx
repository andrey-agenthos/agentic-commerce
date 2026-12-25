import { callOperation } from '@commerce/api-client';
import {
  stocktakeCancel,
  stocktakeReopen,
  stocktakeStart,
  stocktakeSubmit,
} from '@commerce/contracts';
import { useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import { getRouteApi, Link } from '@tanstack/react-router';
import { useState } from 'react';
import { downloadCsv } from '../../../shared/csv';
import { UnsavedChangesDialog, useUnsavedGuard } from '../../../shared/form';
import { useFormat, useT } from '../../../shared/i18n';
import { Button, ConfirmDialog, PageHeader, StatusBadge, useToast } from '../../../shared/ui';
import { stocktakeQuery } from '../api/count-queries';
import { StocktakeCounting } from '../components/stocktake-counting';
import { StocktakeEdit } from '../components/stocktake-edit';
import { StocktakeLinesTable } from '../components/stocktake-lines-table';
import { StocktakeReview, VarianceSummary } from '../components/stocktake-review';
import { useCountQueue } from '../hooks/use-count-queue';
import { useInventory } from '../hooks/use-inventory';
import { apiMessage } from '../lib/api-message';
import { stocktakeMessages as m } from '../lib/stocktake-messages';
import { STOCKTAKE_STATUS } from '../lib/stocktake-status';
import { varianceCsv } from '../lib/variance-csv';

const route = getRouteApi('/$orgSlug/$storeSlug/$envSlug/inventory/stocktakes/$stocktakeId');

/** §12.9 one stocktake: the draft, the counting view, the review and the posted result. */
export function StocktakePage() {
  const t = useT();
  const format = useFormat();
  const { show } = useToast();
  const queryClient = useQueryClient();
  const { stocktakeId } = route.useParams();
  const { client, allowed, warehouseName } = useInventory();
  const { data: take } = useSuspenseQuery(stocktakeQuery(client, stocktakeId));
  const [step, setStep] = useState<'edit' | 'submit' | 'cancel' | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const counts = useCountQueue(client, stocktakeId, (error) => {
    setProblem(apiMessage(error, t(m.counting.rejected)));
  });
  const guard = useUnsavedGuard(counts.waiting > 0);
  const canCount = allowed('inventory:stocktake');
  const canApprove = allowed('inventory:stocktake_approve');
  const status = STOCKTAKE_STATUS[take.status];
  const open = take.status !== 'completed' && take.status !== 'cancelled';

  const run = async (
    operation:
      | typeof stocktakeStart
      | typeof stocktakeSubmit
      | typeof stocktakeReopen
      | typeof stocktakeCancel,
    done: string,
  ) => {
    setStep(null);
    setBusy(true);
    setProblem(null);
    try {
      await callOperation(client, operation, { id: take.id });
      show({ message: done });
    } catch (error) {
      setProblem(apiMessage(error, t(m.page.failed)));
    } finally {
      setBusy(false);
      await queryClient.invalidateQueries();
    }
  };
  const moments = [
    [m.page.created, take.created_at],
    [m.page.started, take.started_at],
    [m.page.submitted, take.submitted_at],
    [m.page.completed, take.completed_at],
    [m.page.cancelled, take.cancelled_at],
  ] as const;

  return (
    <>
      <PageHeader
        title={t(m.page.heading, { number: take.number, name: take.name })}
        actions={
          <>
            {open && canCount ? (
              <Button
                disabled={busy}
                onClick={() => {
                  setStep('cancel');
                }}
              >
                {t(m.page.cancel)}
              </Button>
            ) : null}
            {take.status === 'draft' && canCount ? (
              <>
                <Button
                  disabled={busy}
                  onClick={() => {
                    setStep('edit');
                  }}
                >
                  {t(m.page.edit)}
                </Button>
                <Button
                  variant="primary"
                  disabled={busy}
                  onClick={() => void run(stocktakeStart, t(m.page.startedToast))}
                >
                  {t(m.page.start)}
                </Button>
              </>
            ) : null}
            {take.status === 'counting' && canCount ? (
              <Button
                variant="primary"
                disabled={busy || counts.waiting > 0 || take.counted_line_count === 0}
                onClick={() => {
                  setStep('submit');
                }}
              >
                {t(m.page.submit)}
              </Button>
            ) : null}
            {take.status === 'review' && canApprove ? (
              <Button
                disabled={busy}
                onClick={() => void run(stocktakeReopen, t(m.page.reopenedToast))}
              >
                {t(m.page.reopen)}
              </Button>
            ) : null}
            {take.status === 'completed' ? (
              <>
                <Button
                  onClick={() => {
                    downloadCsv(`${take.number}.csv`, varianceCsv(take, t));
                  }}
                >
                  {t(m.page.export)}
                </Button>
                <Button asChild>
                  <Link
                    from="/$orgSlug/$storeSlug/$envSlug/inventory/stocktakes/$stocktakeId"
                    to="/$orgSlug/$storeSlug/$envSlug/inventory/movements"
                    search={{ q: take.number }}
                  >
                    {t(m.page.movements)}
                  </Link>
                </Button>
              </>
            ) : null}
          </>
        }
      />
      <div className="flex flex-col gap-5 p-6">
        <div className="text-muted-fg flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
          <StatusBadge tone={status.tone}>{t(status.label)}</StatusBadge>
          <span className="text-fg">{warehouseName(take.warehouse_id)}</span>
          <span>{t(m.scope[take.scope.type])}</span>
          {moments.map(([label, at]) =>
            at === null ? null : (
              <span key={label.key}>
                {t(label)} {format.dateTime(at)}
              </span>
            ),
          )}
        </div>
        {take.note ? <p className="text-sm">{take.note}</p> : null}
        {problem ? (
          <p role="alert" className="text-bad-fg text-sm">
            {problem}
          </p>
        ) : null}
        {take.status === 'draft' ? (
          <p className="text-muted-fg text-sm">{t(m.page.draftHint)}</p>
        ) : null}
        {take.status === 'counting' ? (
          <StocktakeCounting client={client} take={take} counts={counts} canCount={canCount} />
        ) : null}
        {take.status === 'review' ? (
          canApprove ? (
            <StocktakeReview client={client} id={take.id} />
          ) : (
            <p className="text-sm">{t(m.page.awaiting)}</p>
          )
        ) : null}
        {take.status === 'completed' ? (
          <div className="grid gap-6 lg:grid-cols-[1fr_18rem]">
            <StocktakeLinesTable take={take} selected={[]} />
            <VarianceSummary take={take} />
          </div>
        ) : null}
      </div>
      {step === 'edit' ? (
        <StocktakeEdit
          client={client}
          take={take}
          onClose={() => {
            setStep(null);
          }}
        />
      ) : null}
      <ConfirmDialog
        open={step === 'submit'}
        onOpenChange={() => {
          setStep(null);
        }}
        title={t(m.page.submit)}
        body={t(m.page.submitBody, { pending: take.line_count - take.counted_line_count })}
        confirmLabel={t(m.page.submit)}
        onConfirm={() => void run(stocktakeSubmit, t(m.page.submittedToast))}
      />
      <ConfirmDialog
        open={step === 'cancel'}
        onOpenChange={() => {
          setStep(null);
        }}
        title={t(m.page.cancel)}
        body={t(m.page.cancelBody, { number: take.number })}
        confirmLabel={t(m.page.cancel)}
        destructive
        onConfirm={() => void run(stocktakeCancel, t(m.page.cancelledToast))}
      />
      <UnsavedChangesDialog guard={guard} />
    </>
  );
}
