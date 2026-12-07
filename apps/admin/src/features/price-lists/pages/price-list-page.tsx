import { ApiRequestError, callOperation } from '@commerce/api-client';
import {
  priceListActivate,
  priceListArchive,
  priceListDeactivate,
  priceListDelete,
  priceListDuplicate,
  priceListUnarchive,
  priceListUpdate,
} from '@commerce/contracts';
import { useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import { getRouteApi, useRouter } from '@tanstack/react-router';
import { useState } from 'react';
import { can, dashboardContextQuery } from '../../dashboard';
import { useT } from '../../../shared/i18n';
import {
  Button,
  Checkbox,
  ConfirmDialog,
  Dialog,
  Input,
  PageHeader,
  StatusBadge,
  Tabs,
  TabsList,
  TabsTrigger,
} from '../../../shared/ui';
import { priceListQuery } from '../api/queries';
import { AssignmentsPanel } from '../components/assignments-panel';
import { GeneralForm, type GeneralPayload } from '../components/general-form';
import { PreviewPanel } from '../components/preview-panel';
import { PricesPanel } from '../components/prices-panel';
import { priceListMessages as m } from '../lib/messages';
import { PRICE_LIST_STATES } from '../lib/price-lists-list';

const route = getRouteApi('/$orgSlug/$storeSlug/$envSlug/price-lists/$priceListId');
const storeRoute = getRouteApi('/$orgSlug/$storeSlug/$envSlug');
const TABS = ['general', 'assignments', 'prices', 'preview'] as const;
type Tab = (typeof TABS)[number];

/** A price list (F12 §12.9): header actions and the General, Assignments, Prices, Preview tabs. */
export function PriceListPage() {
  const t = useT();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { priceListId, ...params } = route.useParams();
  const search = route.useSearch();
  const navigate = route.useNavigate();
  const { environmentId } = storeRoute.useRouteContext();
  const { api } = router.options.context;
  const client = { ...api, environmentId };
  const { data: list } = useSuspenseQuery(priceListQuery(api, environmentId, priceListId));
  const { data: dashboard } = useSuspenseQuery(dashboardContextQuery(api, environmentId));
  const canWrite = can(dashboard.permissions, 'price_lists:write');
  const canDelete = can(dashboard.permissions, 'price_lists:delete');
  const [problem, setProblem] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [duplicating, setDuplicating] = useState(false);
  const [copy, setCopy] = useState({ name: '', entries: true, assignments: false, percent: '' });
  const tab: Tab = search.tab ?? 'general';
  const readOnly = !canWrite || list.status === 'archived';

  const run = async (action: () => Promise<unknown>) => {
    setProblem(null);
    try {
      await action();
      await queryClient.invalidateQueries();
    } catch (error) {
      const first = error instanceof ApiRequestError ? error.body?.errors[0] : undefined;
      setProblem(
        first
          ? `${first.field ? `${first.field}: ` : ''}${first.message}`
          : t(m.detail.actionFailed),
      );
    }
  };
  const transition = (operation: typeof priceListActivate) => () => {
    void run(() => callOperation(client, operation, { id: list.id }));
  };
  const save = (payload: GeneralPayload) =>
    run(() =>
      callOperation(client, priceListUpdate, {
        id: list.id,
        expected_version: list.version,
        ...payload,
      }),
    );

  const status = list.status;
  const actions = [
    {
      key: 'activate',
      label: m.detail.activate,
      show: canWrite && status === 'draft',
      run: transition(priceListActivate),
    },
    {
      key: 'deactivate',
      label: m.detail.deactivate,
      show: canWrite && status === 'active',
      run: transition(priceListDeactivate),
    },
    {
      key: 'archive',
      label: m.detail.archive,
      show: canWrite && status !== 'archived',
      run: transition(priceListArchive),
    },
    {
      key: 'unarchive',
      label: m.detail.unarchive,
      show: canWrite && status === 'archived',
      run: transition(priceListUnarchive),
    },
    {
      key: 'duplicate',
      label: m.detail.duplicate,
      show: canWrite,
      run: () => {
        setDuplicating(true);
      },
    },
    {
      key: 'delete',
      label: m.detail.delete,
      show: canDelete,
      run: () => {
        setConfirming(true);
      },
    },
  ];
  const state = PRICE_LIST_STATES[list.effective_state];

  return (
    <>
      <PageHeader
        title={list.name}
        actions={
          <div className="flex gap-2">
            {actions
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
        <div className="flex flex-wrap items-center gap-3">
          <StatusBadge tone={state.tone}>{t(state.label)}</StatusBadge>
          <span className="text-muted-fg num text-sm">{list.code}</span>
          <span className="text-muted-fg num text-sm">
            {t(m.detail.entries, { count: list.entry_count })}
          </span>
        </div>
        <Tabs
          value={tab}
          onValueChange={(value) => {
            const next = TABS.find((item) => item === value) ?? 'general';
            void navigate({ search: { tab: next } });
          }}
        >
          <TabsList>
            {TABS.map((item) => (
              <TabsTrigger key={item} value={item}>
                {t(m.detail.tabs[item])}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
        {problem ? (
          <p role="alert" className="text-bad-fg text-sm">
            {problem}
          </p>
        ) : null}
        {tab === 'general' ? (
          <GeneralForm
            key={list.version}
            editing
            readOnly={readOnly}
            channels={dashboard.channels}
            initial={{
              name: list.name,
              code: list.code,
              description: list.description ?? '',
              storefront_label: list.storefront_label ?? '',
              channel_id: list.channel_id ?? '',
              currency: list.currency,
              type: list.type,
              adjust_percent: list.adjust_percent ?? '',
              adjust_basis: list.adjust_basis,
              rounding: list.rounding,
              priority: list.priority,
              valid_from: list.valid_from ?? '',
              valid_until: list.valid_until ?? '',
              tier_quantity_basis: list.tier_quantity_basis,
              cap_at_base_price: list.cap_at_base_price,
              promotion_policy: list.promotion_policy,
              allow_order_discounts: list.allow_order_discounts,
              report_as_discount: list.report_as_discount,
              compare_at_mode: list.compare_at_mode,
              is_consumer_facing: list.is_consumer_facing,
              external_reference: list.external_reference ?? '',
            }}
            onSubmit={save}
          />
        ) : null}
        {tab === 'assignments' ? (
          <AssignmentsPanel list={list} client={client} readOnly={readOnly} run={run} />
        ) : null}
        {tab === 'prices' ? (
          <PricesPanel
            list={list}
            client={api}
            environmentId={environmentId}
            readOnly={readOnly}
            run={run}
          />
        ) : null}
        {tab === 'preview' ? (
          <PreviewPanel list={list} client={client} channels={dashboard.channels} />
        ) : null}
      </div>
      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title={t(m.detail.deleteTitle)}
        body={t(m.detail.deleteBody)}
        confirmLabel={t(m.detail.confirmDelete)}
        destructive
        onConfirm={() => {
          setConfirming(false);
          void run(async () => {
            await callOperation(client, priceListDelete, { id: list.id });
            await router.navigate({
              to: '/$orgSlug/$storeSlug/$envSlug/price-lists',
              params,
              search: {},
            });
          });
        }}
      />
      <Dialog
        open={duplicating}
        onOpenChange={setDuplicating}
        title={t(m.detail.duplicateTitle)}
        footer={
          <Button
            variant="primary"
            disabled={copy.name.trim() === ''}
            onClick={() => {
              setDuplicating(false);
              void run(async () => {
                const created = await callOperation(client, priceListDuplicate, {
                  id: list.id,
                  name: copy.name.trim(),
                  copy_entries: copy.entries,
                  copy_assignments: copy.assignments,
                  ...(copy.percent.trim() === ''
                    ? {}
                    : { adjust_entries_percent: copy.percent.trim() }),
                });
                await router.navigate({
                  to: '/$orgSlug/$storeSlug/$envSlug/price-lists/$priceListId',
                  params: { ...params, priceListId: created.id },
                  search: {},
                });
              });
            }}
          >
            {t(m.detail.confirmDuplicate)}
          </Button>
        }
      >
        <div className="flex flex-col gap-3">
          <div className="flex flex-col gap-1">
            <label htmlFor="duplicate-name" className="text-sm font-medium">
              {t(m.detail.duplicateName)}
            </label>
            <Input
              id="duplicate-name"
              value={copy.name}
              onChange={(event) => {
                setCopy({ ...copy, name: event.target.value });
              }}
            />
          </div>
          <label className="flex items-center gap-2 text-sm">
            <Checkbox
              checked={copy.entries}
              onCheckedChange={(checked) => {
                setCopy({ ...copy, entries: checked });
              }}
            />
            {t(m.detail.copyEntries)}
          </label>
          <label className="flex items-center gap-2 text-sm">
            <Checkbox
              checked={copy.assignments}
              onCheckedChange={(checked) => {
                setCopy({ ...copy, assignments: checked });
              }}
            />
            {t(m.detail.copyAssignments)}
          </label>
          <div className="flex flex-col gap-1">
            <label htmlFor="duplicate-percent" className="text-sm font-medium">
              {t(m.detail.adjustEntries)}
            </label>
            <Input
              id="duplicate-percent"
              className="num"
              inputMode="decimal"
              value={copy.percent}
              onChange={(event) => {
                setCopy({ ...copy, percent: event.target.value });
              }}
            />
          </div>
        </div>
      </Dialog>
    </>
  );
}
