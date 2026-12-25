import { callOperation } from '@commerce/api-client';
import {
  stocktakeComplete,
  stocktakeReopen,
  stocktakeRequestRecount,
  type StocktakeDetail,
} from '@commerce/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useId, useState } from 'react';
import { useT } from '../../../shared/i18n';
import {
  Button,
  ConfirmDialog,
  ErrorPanel,
  RadioGroup,
  RadioGroupItem,
  useToast,
} from '../../../shared/ui';
import { stocktakePreviewQuery, type Client } from '../api/count-queries';
import { apiMessage } from '../lib/api-message';
import { stocktakeMessages as m } from '../lib/stocktake-messages';
import { isUncounted } from '../lib/stocktake-status';
import { Variance } from './stocktake-cells';
import { StocktakeLinesTable } from './stocktake-lines-table';

export function VarianceSummary({ take }: { take: StocktakeDetail }) {
  const t = useT();
  const changes = take.lines.map((line) => line.adjustment_quantity ?? 0);
  return (
    <dl className="flex flex-col gap-1 text-sm">
      <div className="flex justify-between gap-4">
        <dt className="text-muted-fg">{t(m.review.linesWithVariance)}</dt>
        <dd className="num">{changes.filter((value) => value !== 0).length}</dd>
      </div>
      <div className="flex justify-between gap-4">
        <dt className="text-muted-fg">{t(m.review.net)}</dt>
        <dd>
          <Variance value={changes.reduce((sum, value) => sum + value, 0)} />
        </dd>
      </div>
      <div className="flex justify-between gap-4">
        <dt className="text-muted-fg">{t(m.review.absolute)}</dt>
        <dd className="num">{changes.reduce((sum, value) => sum + Math.abs(value), 0)}</dd>
      </div>
    </dl>
  );
}

/** §12.9 the review of an approver: differences, items to count again, and completing. */
export function StocktakeReview({ client, id }: { client: Client; id: string }) {
  const t = useT();
  const fieldId = useId();
  const { show } = useToast();
  const queryClient = useQueryClient();
  const preview = useQuery(stocktakePreviewQuery(client, id));
  const [selected, setSelected] = useState<string[]>([]);
  const [policy, setPolicy] = useState<'skip' | 'zero' | ''>('');
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const take = preview.data;

  const run = async (call: () => Promise<unknown>, done: string) => {
    setBusy(true);
    setProblem(null);
    try {
      await call();
      show({ message: done });
    } catch (error) {
      setProblem(apiMessage(error, t(m.page.failed)));
    } finally {
      setBusy(false);
      await queryClient.invalidateQueries();
    }
  };

  if (preview.isError) {
    return (
      <ErrorPanel
        error={preview.error}
        onRetry={() => {
          void preview.refetch();
        }}
      />
    );
  }
  if (!take) return null;
  const uncounted = take.lines.filter(isUncounted).length;
  const changed = take.lines.filter((line) => !!line.adjustment_quantity).length;

  return (
    <div className="grid gap-6 lg:grid-cols-[1fr_18rem]">
      <StocktakeLinesTable take={take} selected={selected} onSelect={setSelected} />
      <div className="flex flex-col gap-4 text-sm">
        <VarianceSummary take={take} />
        {uncounted > 0 ? (
          <div className="flex flex-col gap-2">
            <span id={`${fieldId}-policy`}>{t(m.review.policy, { count: uncounted })}</span>
            <RadioGroup
              aria-labelledby={`${fieldId}-policy`}
              value={policy}
              onValueChange={(value) => {
                setPolicy(value === 'zero' ? 'zero' : 'skip');
              }}
            >
              {(
                [
                  ['skip', m.review.policySkip],
                  ['zero', m.review.policyZero],
                ] as const
              ).map(([value, label]) => (
                <div key={value} className="flex items-center gap-2">
                  <RadioGroupItem id={`${fieldId}-${value}`} value={value} />
                  <label htmlFor={`${fieldId}-${value}`}>{t(label)}</label>
                </div>
              ))}
            </RadioGroup>
          </div>
        ) : null}
        {problem ? (
          <p role="alert" className="text-bad-fg">
            {problem}
          </p>
        ) : null}
        <Button
          variant="primary"
          disabled={busy || (uncounted > 0 && policy === '')}
          onClick={() => {
            setConfirming(true);
          }}
        >
          {t(m.review.complete)}
        </Button>
        <Button
          disabled={busy || selected.length === 0}
          onClick={() => {
            void run(
              async () => {
                await callOperation(client, stocktakeRequestRecount, { id, line_ids: selected });
                // Counts are only taken while counting, so the stocktake goes back to it.
                await callOperation(client, stocktakeReopen, { id });
              },
              t(m.review.recountToast, { count: selected.length }),
            );
          }}
        >
          {t(m.review.recount)}
        </Button>
      </div>
      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title={t(m.review.complete)}
        body={
          policy === 'zero' && uncounted > 0
            ? t(m.review.completeZero, { count: changed, zero: uncounted })
            : t(m.review.completeBody, { count: changed })
        }
        confirmLabel={t(m.review.complete)}
        destructive
        onConfirm={() => {
          setConfirming(false);
          void run(
            () =>
              callOperation(client, stocktakeComplete, {
                id,
                ...(policy === '' || uncounted === 0 ? {} : { uncounted_policy: policy }),
              }),
            t(m.review.completedToast),
          );
        }}
      />
    </div>
  );
}
