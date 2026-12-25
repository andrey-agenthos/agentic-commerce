import { ApiRequestError, callOperation } from '@commerce/api-client';
import {
  promotionActivate,
  promotionArchive,
  promotionDelete,
  promotionDuplicate,
  promotionEnd,
  promotionPause,
  promotionResume,
  promotionUnarchive,
  promotionUnschedule,
  promotionUpdate,
} from '@commerce/contracts';
import { useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import { getRouteApi, useRouter } from '@tanstack/react-router';
import { useState } from 'react';
import { can, dashboardContextQuery } from '../../dashboard';
import { useFormat, useT } from '../../../shared/i18n';
import {
  Button,
  ConfirmDialog,
  Dialog,
  PageHeader,
  StatusBadge,
  type StatusTone,
} from '../../../shared/ui';
import { promotionQuery } from '../api/queries';
import { PromotionBuilder } from '../components/promotion-builder';
import { PromotionUsage } from '../components/promotion-usage';
import { useIssueText, useSummaryLines } from '../components/promotion-summary';
import { TranslationsSheet } from '../components/translations-sheet';
import {
  draftFromPromotion,
  draftToPayload,
  readinessIssues,
  type PromotionDraft,
} from '../lib/builder';
import { builderMessages as b } from '../lib/builder-messages';
import { discountsMessages as m } from '../lib/messages';
import { simulatorMessages } from '../lib/simulator-messages';

const route = getRouteApi('/$orgSlug/$storeSlug/$envSlug/promotions/$promotionId');
const storeRoute = getRouteApi('/$orgSlug/$storeSlug/$envSlug');

const TONES: Record<string, StatusTone> = {
  draft: 'neutral',
  scheduled: 'info',
  active: 'ok',
  paused: 'warn',
  ended: 'neutral',
  archived: 'neutral',
};

type Issue = { field: string; reason: string };

/** A promotion: lifecycle actions, the builder, usage and translations (F13 §12.2). */
export function PromotionPage() {
  const t = useT();
  const format = useFormat();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { promotionId, ...params } = route.useParams();
  const { environmentId } = storeRoute.useRouteContext();
  const { api } = router.options.context;
  const client = { ...api, environmentId };
  const { data: promotion } = useSuspenseQuery(promotionQuery(api, environmentId, promotionId));
  const { data: dashboard } = useSuspenseQuery(dashboardContextQuery(api, environmentId));
  // F20.7: the free shipping promotion of a loyalty tier is kept in step by Loyalty (read-only here).
  const managedByLoyalty =
    promotion.external_reference?.startsWith('loyalty_tier_free_shipping:') === true;
  const canWrite = can(dashboard.permissions, 'discounts:write') && !managedByLoyalty;
  const canPublish = can(dashboard.permissions, 'discounts:publish') && !managedByLoyalty;
  const canDelete = can(dashboard.permissions, 'discounts:delete') && !managedByLoyalty;
  const [problem, setProblem] = useState<string | null>(null);
  const [issues, setIssues] = useState<Issue[]>([]);
  const [conflict, setConflict] = useState(false);
  const [confirming, setConfirming] = useState<'delete' | 'end' | 'activate' | null>(null);
  const [translating, setTranslating] = useState(false);
  const summaryLines = useSummaryLines(dashboard.channels);
  const issueText = useIssueText(dashboard.channels);
  const draft = draftFromPromotion(promotion);

  const run = async (action: () => Promise<unknown>) => {
    setProblem(null);
    setIssues([]);
    setConflict(false);
    try {
      await action();
      await queryClient.invalidateQueries();
    } catch (error) {
      const details = error instanceof ApiRequestError ? error.body?.errors[0]?.details : undefined;
      if (
        error instanceof ApiRequestError &&
        error.code === 'CONFLICT' &&
        (details as { current_version?: number } | undefined)?.current_version !== undefined
      ) {
        setConflict(true);
        return;
      }
      const first = error instanceof ApiRequestError ? error.body?.errors[0] : undefined;
      const listed = (first?.details as { issues?: Issue[] } | undefined)?.issues;
      if (listed && listed.length > 0) setIssues(listed);
      setProblem(
        first
          ? `${first.field ? `${first.field}: ` : ''}${first.message}`
          : t(m.detail.actionFailed),
      );
    }
  };
  const transition = (operation: typeof promotionActivate) => () => {
    void run(() => callOperation(client, operation, { id: promotion.id }));
  };

  const save = (next: PromotionDraft) => {
    const { type, ...payload } = draftToPayload(next);
    return run(() =>
      callOperation(client, promotionUpdate, {
        id: promotion.id,
        expected_version: promotion.version,
        rules_mode: 'replace',
        ...(promotion.started_at === null ? { type } : {}),
        ...payload,
      }),
    );
  };

  const status = promotion.status;
  const lifecycle: {
    key: string;
    label: typeof m.detail.activate;
    show: boolean;
    run: () => void;
  }[] = [
    {
      key: 'activate',
      label: m.detail.activate,
      show: canPublish && status === 'draft',
      run: () => {
        setConfirming('activate');
      },
    },
    {
      key: 'unschedule',
      label: m.detail.unschedule,
      show: canPublish && status === 'scheduled',
      run: transition(promotionUnschedule),
    },
    {
      key: 'pause',
      label: m.detail.pause,
      show: canPublish && status === 'active',
      run: transition(promotionPause),
    },
    {
      key: 'resume',
      label: m.detail.resume,
      show: canPublish && status === 'paused',
      run: transition(promotionResume),
    },
    {
      key: 'end',
      label: m.detail.end,
      show: canPublish && (status === 'active' || status === 'paused'),
      run: () => {
        setConfirming('end');
      },
    },
    {
      key: 'archive',
      label: m.detail.archive,
      show: canWrite && (status === 'draft' || status === 'ended' || status === 'paused'),
      run: transition(promotionArchive),
    },
    {
      key: 'unarchive',
      label: m.detail.unarchive,
      show: canWrite && status === 'archived',
      run: transition(promotionUnarchive),
    },
    {
      key: 'duplicate',
      label: m.detail.duplicate,
      show: canWrite,
      run: () => {
        void run(async () => {
          const copy = await callOperation(client, promotionDuplicate, { id: promotion.id });
          await router.navigate({
            to: '/$orgSlug/$storeSlug/$envSlug/promotions/$promotionId',
            params: { ...params, promotionId: copy.id },
          });
        });
      },
    },
    {
      key: 'delete',
      label: m.detail.delete,
      show: canDelete && status === 'draft',
      run: () => {
        setConfirming('delete');
      },
    },
  ];
  const pending = readinessIssues(draft);

  return (
    <>
      <PageHeader
        title={promotion.name}
        actions={
          <div className="flex gap-2">
            <Button
              onClick={() => {
                void router.navigate({
                  to: '/$orgSlug/$storeSlug/$envSlug/promotions/simulator',
                  params,
                  search: { promotion: promotion.id },
                });
              }}
            >
              {t(simulatorMessages.test)}
            </Button>
            <Button
              onClick={() => {
                setTranslating(true);
              }}
            >
              {t(b.actions.translations)}
            </Button>
            {lifecycle
              .filter((action) => action.show)
              .map((action) => (
                <Button
                  key={action.key}
                  variant={action.key === 'activate' ? 'primary' : 'secondary'}
                  onClick={action.run}
                >
                  {t(action.label)}
                </Button>
              ))}
          </div>
        }
      />
      <div className="flex flex-col gap-4 p-6">
        <div className="flex flex-wrap items-center gap-2">
          <StatusBadge tone={TONES[status] ?? 'neutral'}>{t(m.statuses[status])}</StatusBadge>
          <span className="text-muted-fg text-sm">
            {t(m.detail.since, { date: format.date(promotion.created_at) })}
          </span>
          <span className="text-muted-fg num text-sm">
            {t(m.detail.redemptions, { count: promotion.redemption_count })}
          </span>
        </div>
        {managedByLoyalty ? (
          <p data-testid="managed-by-loyalty" className="text-muted-fg text-sm">
            {t(m.detail.managedByLoyalty)}
          </p>
        ) : null}
        {problem ? (
          <div role="alert" className="text-bad-fg text-sm">
            <p>{problem}</p>
            {issues.length > 0 ? (
              <>
                <p>{t(m.detail.issues)}</p>
                <ul className="list-disc pl-5">
                  {issues.map((issue) => (
                    <li key={`${issue.field}:${issue.reason}`} className="num">
                      {t(m.detail.issue, { field: issue.field, reason: issue.reason })}
                    </li>
                  ))}
                </ul>
              </>
            ) : null}
          </div>
        ) : null}
        <PromotionBuilder
          key={promotion.version}
          mode="edit"
          initial={draft}
          channels={dashboard.channels}
          client={client}
          timeZone={dashboard.store_settings.timezone}
          readOnly={!canWrite || status === 'archived'}
          onSubmit={save}
          banner={
            <>
              {conflict ? (
                <div
                  role="alert"
                  className="border-border bg-warn-bg flex items-center gap-3 rounded-md border p-3 text-sm"
                >
                  <span>{t(b.actions.conflict)}</span>
                  <Button
                    size="sm"
                    className="ml-auto"
                    onClick={() => {
                      setConflict(false);
                      void queryClient.invalidateQueries();
                    }}
                  >
                    {t(b.actions.reload)}
                  </Button>
                </div>
              ) : null}
              {status === 'active' ? (
                <p className="border-border bg-info-bg rounded-md border p-3 text-sm">
                  {t(b.actions.liveBanner)}
                </p>
              ) : null}
            </>
          }
          aside={
            <PromotionUsage promotion={promotion} client={client} channels={dashboard.channels} />
          }
        />
      </div>
      <Dialog
        open={confirming === 'activate'}
        onOpenChange={(open) => {
          if (!open) setConfirming(null);
        }}
        title={t(b.actions.activateTitle)}
        footer={
          <Button
            variant="primary"
            onClick={() => {
              setConfirming(null);
              transition(promotionActivate)();
            }}
          >
            {t(b.actions.confirmActivate)}
          </Button>
        }
      >
        <ul className="flex flex-col gap-1 text-sm">
          {summaryLines(draft).map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
        {pending.length > 0 ? (
          <p role="alert" className="text-bad-fg mt-3 text-sm">
            {t(b.actions.activateIssues, { issues: pending.map(issueText).join(' ') })}
          </p>
        ) : null}
      </Dialog>
      <ConfirmDialog
        open={confirming === 'delete'}
        onOpenChange={(open) => {
          if (!open) setConfirming(null);
        }}
        title={t(m.detail.deleteTitle)}
        body={t(m.detail.deleteBody)}
        confirmLabel={t(m.detail.confirmDelete)}
        destructive
        onConfirm={() => {
          setConfirming(null);
          void run(async () => {
            await callOperation(client, promotionDelete, { id: promotion.id });
            await router.navigate({
              to: '/$orgSlug/$storeSlug/$envSlug/promotions',
              params,
              search: {},
            });
          });
        }}
      />
      <ConfirmDialog
        open={confirming === 'end'}
        onOpenChange={(open) => {
          if (!open) setConfirming(null);
        }}
        title={t(m.detail.endTitle)}
        body={t(m.detail.endBody)}
        confirmLabel={t(m.detail.confirmEnd)}
        destructive
        onConfirm={() => {
          setConfirming(null);
          transition(promotionEnd)();
        }}
      />
      <TranslationsSheet
        open={translating}
        onOpenChange={setTranslating}
        promotion={promotion}
        locales={dashboard.content_locales.filter((locale) => locale !== dashboard.default_locale)}
        client={client}
        readOnly={!canWrite}
      />
    </>
  );
}
