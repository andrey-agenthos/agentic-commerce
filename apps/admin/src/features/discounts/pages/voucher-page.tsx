import { ApiRequestError, callOperation } from '@commerce/api-client';
import {
  voucherActivate,
  voucherArchive,
  voucherDelete,
  voucherDuplicate,
  voucherEnd,
  voucherPause,
  voucherResume,
  voucherUnarchive,
  voucherUnschedule,
  voucherUpdate,
  type Voucher,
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
  Tabs,
  TabsList,
  TabsTrigger,
  type StatusTone,
} from '../../../shared/ui';
import { voucherQuery } from '../api/voucher-queries';
import { CodeManager } from '../components/code-manager';
import { Section } from '../components/section';
import { VoucherForm } from '../components/voucher-form';
import { BatchesPanel, RedemptionsPanel } from '../components/voucher-panels';
import { builderMessages as b } from '../lib/builder-messages';
import { discountsMessages } from '../lib/messages';
import { VOUCHER_TABS } from '../lib/search-schemas';
import { draftFromVoucher, voucherDraftToPayload, type VoucherDraft } from '../lib/voucher-form';
import { voucherMessages as m } from '../lib/voucher-messages';

const route = getRouteApi('/$orgSlug/$storeSlug/$envSlug/vouchers/$voucherId');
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
type Tab = (typeof VOUCHER_TABS)[number];
type Channel = { id: string; name: string; currency: string };

/** A voucher: lifecycle actions, the editor, codes, batches and redemptions (F13 §12.4–12.5). */
export function VoucherPage() {
  const t = useT();
  const router = useRouter();
  const queryClient = useQueryClient();
  const search = route.useSearch();
  const navigate = route.useNavigate();
  const { voucherId, ...params } = route.useParams();
  const { environmentId } = storeRoute.useRouteContext();
  const { api } = router.options.context;
  const client = { ...api, environmentId };
  const { data: voucher } = useSuspenseQuery(voucherQuery(api, environmentId, voucherId));
  const { data: dashboard } = useSuspenseQuery(dashboardContextQuery(api, environmentId));
  const permissions = dashboard.permissions;
  const canWrite = can(permissions, 'discounts:write');
  const canPublish = can(permissions, 'discounts:publish');
  const canDelete = can(permissions, 'discounts:delete');
  const [problem, setProblem] = useState<string | null>(null);
  const [issues, setIssues] = useState<Issue[]>([]);
  const [conflict, setConflict] = useState(false);
  const [confirming, setConfirming] = useState<'delete' | 'end' | null>(null);
  const tab: Tab = search.tab ?? 'details';
  const channelName = (id: string) =>
    dashboard.channels.find((channel) => channel.id === id)?.name ?? id;

  const run = async (action: () => Promise<unknown>) => {
    setProblem(null);
    setIssues([]);
    setConflict(false);
    try {
      await action();
      await queryClient.invalidateQueries();
    } catch (error) {
      const first = error instanceof ApiRequestError ? error.body?.errors[0] : undefined;
      const details = first?.details as { current_version?: number; issues?: Issue[] } | undefined;
      if (
        error instanceof ApiRequestError &&
        error.code === 'CONFLICT' &&
        details?.current_version !== undefined
      ) {
        setConflict(true);
        return;
      }
      if (details?.issues && details.issues.length > 0) setIssues(details.issues);
      setProblem(
        first
          ? `${first.field ? `${first.field}: ` : ''}${first.message}`
          : t(m.detail.actionFailed),
      );
    }
  };
  const transition = (operation: typeof voucherActivate) => () => {
    void run(() =>
      callOperation(client, operation, { id: voucher.id, expected_version: voucher.version }),
    );
  };
  const save = (draft: VoucherDraft) => {
    const { type, ...payload } = voucherDraftToPayload(draft);
    return run(() =>
      callOperation(client, voucherUpdate, {
        id: voucher.id,
        expected_version: voucher.version,
        ...(voucher.usage_count === 0 ? { type } : {}),
        ...payload,
      }),
    );
  };

  const status = voucher.status;
  const editable = canWrite && status !== 'archived';
  const lifecycle = [
    {
      key: 'activate',
      label: m.detail.activate,
      show: canPublish && status === 'draft',
      run: transition(voucherActivate),
    },
    {
      key: 'unschedule',
      label: m.detail.unschedule,
      show: canPublish && status === 'scheduled',
      run: transition(voucherUnschedule),
    },
    {
      key: 'pause',
      label: m.detail.pause,
      show: canPublish && status === 'active',
      run: transition(voucherPause),
    },
    {
      key: 'resume',
      label: m.detail.resume,
      show: canPublish && status === 'paused',
      run: transition(voucherResume),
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
      run: transition(voucherArchive),
    },
    {
      key: 'unarchive',
      label: m.detail.unarchive,
      show: canWrite && status === 'archived',
      run: transition(voucherUnarchive),
    },
    {
      key: 'duplicate',
      label: m.detail.duplicate,
      show: canWrite,
      run: () => {
        void run(async () => {
          const copy = await callOperation(client, voucherDuplicate, {
            id: voucher.id,
            copy_codes: false,
          });
          await router.navigate({
            to: '/$orgSlug/$storeSlug/$envSlug/vouchers/$voucherId',
            params: { ...params, voucherId: copy.id },
            search: {},
          });
        });
      },
    },
    {
      key: 'delete',
      label: m.detail.delete,
      show: canDelete && voucher.usage_count === 0,
      run: () => {
        setConfirming('delete');
      },
    },
  ];

  return (
    <>
      <PageHeader
        title={voucher.name}
        actions={lifecycle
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
      >
        <StatusBadge tone={TONES[status] ?? 'neutral'}>
          {t(discountsMessages.statuses[status])}
        </StatusBadge>
        <Tabs
          value={tab}
          onValueChange={(next) => {
            void navigate({ search: { tab: next as Tab }, replace: true });
          }}
        >
          <TabsList>
            {VOUCHER_TABS.map((value) => (
              <TabsTrigger key={value} value={value}>
                {t(m.detail.tabs[value])}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
      </PageHeader>
      <div className="flex flex-col gap-4 p-6">
        {problem ? (
          <div role="alert" className="text-bad-fg text-sm">
            <p>{problem}</p>
            {issues.length > 0 ? (
              <ul className="list-disc pl-5">
                {issues.map((issue) => (
                  <li key={`${issue.field}:${issue.reason}`} className="num">
                    {t(m.detail.issue, { field: issue.field, reason: issue.reason })}
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        ) : null}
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
        {tab === 'details' ? (
          <VoucherForm
            key={voucher.version}
            mode="edit"
            initial={draftFromVoucher(voucher)}
            typeLocked={voucher.usage_count > 0}
            readOnly={!editable}
            channels={dashboard.channels}
            client={client}
            timeZone={dashboard.store_settings.timezone}
            onSubmit={save}
            aside={<VoucherUsage voucher={voucher} channels={dashboard.channels} />}
          />
        ) : null}
        {tab === 'codes' ? (
          <CodeManager
            voucher={voucher}
            client={client}
            canWrite={editable}
            canDelete={canDelete}
            canExport={can(permissions, 'discounts:export_codes')}
            canImport={can(permissions, 'imports:run')}
            batchId={search.batch ?? ''}
          />
        ) : null}
        {tab === 'batches' ? (
          <BatchesPanel
            voucherId={voucher.id}
            client={client}
            canWrite={canWrite}
            onShowCodes={(batch) => {
              void navigate({ search: { tab: 'codes', batch } });
            }}
          />
        ) : null}
        {tab === 'redemptions' ? (
          <RedemptionsPanel
            voucherId={voucher.id}
            client={client}
            canWrite={canWrite}
            channelName={channelName}
          />
        ) : null}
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
            await callOperation(client, voucherDelete, { id: voucher.id });
            await router.navigate({
              to: '/$orgSlug/$storeSlug/$envSlug/vouchers',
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
          transition(voucherEnd)();
        }}
      />
    </>
  );
}

/** Usage at a glance: uses against the limit, codes, discount given per channel. */
function VoucherUsage({ voucher, channels }: { voucher: Voucher; channels: readonly Channel[] }) {
  const t = useT();
  const format = useFormat();
  return (
    <Section title={t(m.sections.usage)}>
      <p className="num text-sm">
        {voucher.usage_limit === null
          ? t(m.detail.usedUnlimited, { used: String(voucher.usage_count) })
          : t(m.detail.used, {
              used: String(voucher.usage_count),
              limit: String(voucher.usage_limit),
            })}
      </p>
      <p className="num text-sm">
        {t(m.detail.codes, {
          count: voucher.codes_count,
          used: String(voucher.used_codes_count),
        })}
      </p>
      {Object.entries(voucher.discount_totals).map(([channelId, amount]) => {
        const channel = channels.find((item) => item.id === channelId);
        return (
          <p key={channelId} className="num text-muted-fg text-sm">
            {t(m.detail.spent, {
              channel: channel?.name ?? channelId,
              amount: channel ? format.money(amount, channel.currency) : amount,
            })}
          </p>
        );
      })}
    </Section>
  );
}
