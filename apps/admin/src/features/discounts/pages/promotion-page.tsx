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
  PageHeader,
  StatusBadge,
  type StatusTone,
} from '../../../shared/ui';
import { promotionQuery } from '../api/queries';
import { PromotionForm, type PromotionPayload } from '../components/promotion-form';
import { discountsMessages as m } from '../lib/messages';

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
  const canWrite = can(dashboard.permissions, 'discounts:write');
  const canPublish = can(dashboard.permissions, 'discounts:publish');
  const canDelete = can(dashboard.permissions, 'discounts:delete');
  const [problem, setProblem] = useState<string | null>(null);
  const [issues, setIssues] = useState<Issue[]>([]);
  const [confirming, setConfirming] = useState<'delete' | 'end' | null>(null);

  const run = async (action: () => Promise<unknown>) => {
    setProblem(null);
    setIssues([]);
    try {
      await action();
      await queryClient.invalidateQueries();
    } catch (error) {
      const first = error instanceof ApiRequestError ? error.body?.errors[0] : undefined;
      const listed = (first?.details as { issues?: Issue[] } | undefined)?.issues;
      if (listed && listed.length > 0) setIssues(listed);
      setProblem(first?.message ?? t(m.detail.actionFailed));
    }
  };
  const transition = (operation: typeof promotionActivate) => () => {
    void run(() => callOperation(client, operation, { id: promotion.id }));
  };

  const save = (payload: PromotionPayload) =>
    run(() =>
      callOperation(client, promotionUpdate, {
        id: promotion.id,
        expected_version: promotion.version,
        ...payload,
      }),
    );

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
      run: transition(promotionActivate),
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
      show: canWrite && (status === 'draft' || status === 'ended'),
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

  return (
    <>
      <PageHeader
        title={promotion.name}
        actions={
          <div className="flex gap-2">
            {lifecycle
              .filter((action) => action.show)
              .map((action) => (
                <Button key={action.key} onClick={action.run}>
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
        <PromotionForm
          key={promotion.version}
          initial={{
            name: promotion.name,
            type: promotion.type,
            priority: promotion.priority,
            starts_at: promotion.starts_at ?? '',
            ends_at: promotion.ends_at ?? '',
            external_reference: promotion.external_reference ?? '',
            storefront_label: promotion.storefront_label ?? '',
            show_on_storefront: promotion.show_on_storefront,
          }}
          typeLocked={promotion.started_at !== null}
          readOnly={!canWrite || status === 'archived'}
          onSubmit={save}
        />
        <section className="max-w-2xl">
          <h2 className="mb-2 text-sm font-semibold">{t(m.detail.rules)}</h2>
          {promotion.rules.length === 0 ? (
            <p className="text-muted-fg text-sm">{t(m.detail.noRules)}</p>
          ) : (
            <ul className="text-sm">
              {promotion.rules.map((rule) => (
                <li key={rule.id}>
                  {t(m.detail.rule, {
                    name: rule.name ?? t(m.detail.unnamedRule),
                    reward: rule.reward_type,
                    channels: String(rule.channels.length),
                  })}
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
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
    </>
  );
}
