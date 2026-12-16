import { ApiRequestError, callOperation } from '@commerce/api-client';
import {
  REDEMPTION_STATUSES,
  discountCodeBatchCancel,
  voucherRedemptionRelease,
  type VoucherRedemption,
} from '@commerce/contracts';
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useFormat, useT } from '../../../shared/i18n';
import {
  Button,
  ConfirmDialog,
  EmptyPanel,
  Select,
  StatusBadge,
  type StatusTone,
} from '../../../shared/ui';
import type { Client } from '../api/search';
import { voucherBatchesQuery, voucherRedemptionsQuery } from '../api/voucher-queries';
import { voucherMessages as m } from '../lib/voucher-messages';

const BATCH_TONES: Record<string, StatusTone> = {
  pending: 'info',
  running: 'info',
  completed: 'ok',
  failed: 'bad',
  cancelled: 'neutral',
};
const REDEMPTION_TONES: Record<string, StatusTone> = {
  reserved: 'info',
  redeemed: 'ok',
  released: 'neutral',
};

const errorText = (error: unknown, fallback: string) => {
  const first = error instanceof ApiRequestError ? error.body?.errors[0] : undefined;
  return first ? first.message : fallback;
};

/** Generation and import batches with progress and rejected rows (F13 §12.5 batches). */
export function BatchesPanel({
  voucherId,
  client,
  canWrite,
  onShowCodes,
}: {
  voucherId: string;
  client: Client;
  canWrite: boolean;
  onShowCodes: (batchId: string) => void;
}) {
  const t = useT();
  const format = useFormat();
  const queryClient = useQueryClient();
  const [problem, setProblem] = useState<string | null>(null);
  const query = useQuery({
    ...voucherBatchesQuery(client, voucherId),
    // A running batch is polled until it settles.
    refetchInterval: (current) =>
      current.state.data?.items.some(
        (batch) => batch.status === 'pending' || batch.status === 'running',
      )
        ? 3000
        : false,
  });
  const batches = query.data?.items ?? [];
  if (query.isPending) return null;
  if (batches.length === 0) return <EmptyPanel title={t(m.batches.empty)} />;

  return (
    <section aria-label={t(m.detail.tabs.batches)} className="flex flex-col gap-3">
      {problem ? (
        <p role="alert" className="text-bad-fg text-sm">
          {problem}
        </p>
      ) : null}
      <ul className="flex flex-col gap-2">
        {batches.map((batch) => (
          <li
            key={batch.id}
            className="border-border flex flex-col gap-2 rounded-md border p-3 text-sm"
          >
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-medium">{t(m.batches.kinds[batch.kind])}</span>
              <StatusBadge tone={BATCH_TONES[batch.status] ?? 'neutral'}>
                {t(m.batches.statuses[batch.status])}
              </StatusBadge>
              <span className="text-muted-fg num">{format.dateTime(batch.created_at)}</span>
              <span className="num">
                {t(m.batches.counts, {
                  created: String(batch.created_count),
                  requested: String(batch.requested_count),
                  skipped: String(batch.skipped_count),
                })}
              </span>
              <div className="ml-auto flex gap-2">
                {batch.created_count > 0 ? (
                  <Button
                    size="sm"
                    onClick={() => {
                      onShowCodes(batch.id);
                    }}
                  >
                    {t(m.batches.showCodes)}
                  </Button>
                ) : null}
                {canWrite && batch.status === 'pending' ? (
                  <Button
                    size="sm"
                    onClick={() => {
                      setProblem(null);
                      void callOperation(client, discountCodeBatchCancel, { id: batch.id })
                        .then(() => queryClient.invalidateQueries())
                        .catch((error: unknown) => {
                          setProblem(errorText(error, t(m.detail.actionFailed)));
                        });
                    }}
                  >
                    {t(m.batches.cancel)}
                  </Button>
                ) : null}
              </div>
            </div>
            {batch.error ? <p className="text-bad-fg">{batch.error}</p> : null}
            {batch.errors.length > 0 ? (
              <details>
                <summary className="text-bad-fg cursor-pointer">
                  {t(m.batches.errors, { count: batch.errors.length })}
                </summary>
                <ul className="num mt-1 text-xs">
                  {batch.errors.map((row) => (
                    <li key={`${String(row.row)}:${row.code}`}>
                      {t(m.batches.error, {
                        row: String(row.row),
                        code: row.code,
                        error: row.error,
                      })}
                    </li>
                  ))}
                </ul>
              </details>
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  );
}

const ALL = 'all';

/** Reservations and redemptions with manual release (F13 §12.4 usage, §7.3). */
export function RedemptionsPanel({
  voucherId,
  client,
  canWrite,
  channelName,
}: {
  voucherId: string;
  client: Client;
  canWrite: boolean;
  channelName: (id: string) => string;
}) {
  const t = useT();
  const format = useFormat();
  const queryClient = useQueryClient();
  const [status, setStatus] = useState('');
  const [releasing, setReleasing] = useState<VoucherRedemption | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const query = useInfiniteQuery(voucherRedemptionsQuery(client, voucherId, status));
  const rows = query.data?.pages.flatMap((page) => page.items) ?? [];

  return (
    <section aria-label={t(m.detail.tabs.redemptions)} className="flex flex-col gap-3">
      <Select
        aria-label={t(m.redemptions.statusFilter)}
        value={status === '' ? ALL : status}
        onValueChange={(next) => {
          setStatus(next === ALL ? '' : next);
        }}
        options={[
          { value: ALL, label: t(m.redemptions.allStatuses) },
          ...REDEMPTION_STATUSES.map((value) => ({
            value,
            label: t(m.redemptions.statuses[value]),
          })),
        ]}
      />
      {problem ? (
        <p role="alert" className="text-bad-fg text-sm">
          {problem}
        </p>
      ) : null}
      {query.isPending ? null : rows.length === 0 ? (
        <EmptyPanel title={t(m.redemptions.empty)} />
      ) : (
        <table className="w-full text-left text-sm">
          <thead className="text-muted-fg text-xs">
            <tr className="border-border border-b">
              <th className="py-2">{t(m.redemptions.date)}</th>
              <th className="py-2">{t(m.redemptions.code)}</th>
              <th className="py-2">{t(m.redemptions.status)}</th>
              <th className="py-2">{t(m.redemptions.order)}</th>
              <th className="py-2">{t(m.redemptions.customer)}</th>
              <th className="py-2">{t(m.redemptions.channel)}</th>
              <th className="py-2 text-right">{t(m.redemptions.amount)}</th>
              <th className="py-2" />
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.id} className="border-border h-11 border-b">
                <td className="num">{format.dateTime(row.redeemed_at ?? row.created_at)}</td>
                <td className="num">{row.code}</td>
                <td>
                  <StatusBadge tone={REDEMPTION_TONES[row.status] ?? 'neutral'}>
                    {t(m.redemptions.statuses[row.status])}
                  </StatusBadge>
                  {row.release_reason ? (
                    <span className="text-muted-fg ml-2 text-xs">
                      {t(m.redemptions.reasons[row.release_reason])}
                    </span>
                  ) : null}
                </td>
                <td className="num">{row.order_id ?? row.checkout_id ?? ''}</td>
                <td>{row.customer_email ?? row.customer_id ?? t(m.redemptions.guest)}</td>
                <td>{channelName(row.channel_id)}</td>
                <td className="num text-right">
                  {format.money(row.discount_amount, row.currency)}
                </td>
                <td className="text-right">
                  {canWrite && row.status !== 'released' ? (
                    <Button
                      size="sm"
                      onClick={() => {
                        setReleasing(row);
                      }}
                    >
                      {t(m.redemptions.release)}
                    </Button>
                  ) : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {query.hasNextPage ? (
        <div className="flex justify-center">
          <Button
            disabled={query.isFetchingNextPage}
            onClick={() => {
              void query.fetchNextPage();
            }}
          >
            {t(m.codes.more)}
          </Button>
        </div>
      ) : null}
      <ConfirmDialog
        open={releasing !== null}
        onOpenChange={(open) => {
          if (!open) setReleasing(null);
        }}
        title={t(m.redemptions.releaseTitle)}
        body={t(m.redemptions.releaseBody)}
        confirmLabel={t(m.redemptions.release)}
        onConfirm={() => {
          const row = releasing;
          setReleasing(null);
          if (!row) return;
          setProblem(null);
          void callOperation(client, voucherRedemptionRelease, { id: row.id, reason: 'manual' })
            .then(() => queryClient.invalidateQueries())
            .catch((error: unknown) => {
              setProblem(errorText(error, t(m.detail.actionFailed)));
            });
        }}
      />
    </section>
  );
}
