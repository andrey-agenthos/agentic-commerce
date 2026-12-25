import { ApiRequestError, callOperation } from '@commerce/api-client';
import { draftOrderComplete, draftOrderDelete, type DraftOrder } from '@commerce/contracts';
import { useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import { getRouteApi, useRouter } from '@tanstack/react-router';
import { useState } from 'react';
import { can, dashboardContextQuery } from '../../dashboard';
import { useFormat, useT } from '../../../shared/i18n';
import { Button, Checkbox, ConfirmDialog, Dialog, PageHeader } from '../../../shared/ui';
import { draftQuery } from '../api/queries';
import {
  DraftAddresses,
  DraftCustomer,
  DraftDelivery,
  DraftDiscounts,
  DraftProducts,
  DraftSummary,
  type DraftEditor,
} from '../components/draft-cards';
import { draftMessages as m } from '../lib/draft-messages';

const route = getRouteApi('/$orgSlug/$storeSlug/$envSlug/draft-orders/$draftId');
const storeRoute = getRouteApi('/$orgSlug/$storeSlug/$envSlug');

/**
 * §12.6 the draft order editor (slice F18.4, dashboard part): products, customer and addresses,
 * delivery, vouchers and the summary; every change is one draft operation with the draft's
 * version, and the answer replaces the draft. Complete is enabled once `draft.missing` is empty.
 */
export function DraftPage() {
  const t = useT();
  const format = useFormat();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { orgSlug, storeSlug, envSlug, draftId } = route.useParams();
  const { environmentId } = storeRoute.useRouteContext();
  const { api } = router.options.context;
  const client = { ...api, environmentId };
  const query = draftQuery(api, environmentId, draftId);
  const { data: draft } = useSuspenseQuery(query);
  const { data: dashboard } = useSuspenseQuery(dashboardContextQuery(api, environmentId));
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [dialog, setDialog] = useState<'complete' | 'delete' | null>(null);
  const [notify, setNotify] = useState(true);
  const [oversell, setOversell] = useState(false);
  const base = `/${orgSlug}/${storeSlug}/${envSlug}`;
  const canWrite = can(dashboard.permissions, 'draft_orders:write');

  const editor: DraftEditor = {
    client,
    draft,
    busy,
    canWrite,
    canOverridePrice: can(dashboard.permissions, 'draft_orders:override_price'),
    canDiscount: can(dashboard.permissions, 'discounts:apply_manual'),
    canReadCustomers: can(dashboard.permissions, 'customers:read'),
    change: async (action) => {
      setBusy(true);
      setProblem(null);
      try {
        const next = await action(draft.version);
        queryClient.setQueryData(query.queryKey, next);
        return true;
      } catch (error) {
        const first = error instanceof ApiRequestError ? error.body?.errors[0] : undefined;
        if (first?.code === 'CONFLICT') {
          await queryClient.invalidateQueries({ queryKey: query.queryKey });
          setProblem(t(m.conflict));
        } else setProblem(first?.message ?? t(m.failed));
        return false;
      } finally {
        setBusy(false);
      }
    },
  };

  const finish = async (action: () => Promise<string>) => {
    setBusy(true);
    setProblem(null);
    try {
      const href = await action();
      setDialog(null);
      await queryClient.invalidateQueries();
      void router.navigate({ href });
    } catch (error) {
      const first = error instanceof ApiRequestError ? error.body?.errors[0] : undefined;
      setProblem(first?.message ?? t(m.failed));
      setDialog(null);
    } finally {
      setBusy(false);
    }
  };

  const number = draft.draft_number ?? '';
  const missing: DraftOrder['draft']['missing'] = draft.draft.missing;

  return (
    <>
      <PageHeader
        title={t(m.heading, { number })}
        actions={
          <>
            {can(dashboard.permissions, 'draft_orders:delete') ? (
              <Button
                disabled={busy}
                onClick={() => {
                  setDialog('delete');
                }}
              >
                {t(m.delete.action)}
              </Button>
            ) : null}
            {can(dashboard.permissions, 'draft_orders:complete') ? (
              <Button
                variant="primary"
                disabled={busy || missing.length > 0}
                onClick={() => {
                  setNotify(true);
                  setOversell(false);
                  setDialog('complete');
                }}
              >
                {t(m.complete.action)}
              </Button>
            ) : null}
          </>
        }
      />
      <div className="grid gap-6 p-6 lg:grid-cols-[1fr_20rem]">
        <div className="flex min-w-0 flex-col gap-4">
          {draft.draft.expires_at ? (
            <p className="text-muted-fg text-sm">
              {t(m.expires, { date: format.dateTime(draft.draft.expires_at) })}
            </p>
          ) : null}
          {problem ? (
            <p role="alert" className="text-bad-fg text-sm">
              {problem}
            </p>
          ) : null}
          {draft.draft.warnings.length > 0 ? (
            <ul className="bg-warn-bg text-warn-fg rounded-lg p-3 text-sm">
              {draft.draft.warnings.map((warning) => (
                <li key={`${warning.code}-${warning.line_id ?? ''}`}>
                  {t(m.warning[warning.code])}
                </li>
              ))}
            </ul>
          ) : null}
          <DraftProducts editor={editor} />
          <DraftDelivery editor={editor} />
          <DraftDiscounts editor={editor} />
        </div>
        <aside className="flex flex-col gap-4">
          <DraftSummary draft={draft} />
          {missing.length > 0 ? (
            <section className="border-border rounded-lg border p-3 text-sm">
              <h2 className="mb-1 font-semibold">{t(m.missing.title)}</h2>
              <ul className="list-disc pl-5">
                {missing.map((item) => (
                  <li key={item}>{t(m.missing[item])}</li>
                ))}
              </ul>
            </section>
          ) : null}
          <DraftCustomer editor={editor} />
          <DraftAddresses editor={editor} />
        </aside>
      </div>

      <Dialog
        open={dialog === 'complete'}
        onOpenChange={(next) => {
          if (!next) setDialog(null);
        }}
        title={t(m.complete.title, { number })}
        description={t(m.complete.body)}
        footer={
          <Button
            variant="primary"
            disabled={busy}
            onClick={() => {
              void finish(async () => {
                const order = await callOperation(client, draftOrderComplete, {
                  id: draft.id,
                  expected_version: draft.version,
                  notify_customer: notify,
                  allow_oversell: oversell,
                });
                return `${base}/orders/${order.id}`;
              });
            }}
          >
            {t(m.complete.action)}
          </Button>
        }
      >
        <div className="flex flex-col gap-2 text-sm">
          <label className="flex items-center gap-2">
            <Checkbox checked={notify} onCheckedChange={setNotify} />
            <span>{t(m.complete.notify)}</span>
          </label>
          <label className="flex items-center gap-2">
            <Checkbox checked={oversell} onCheckedChange={setOversell} />
            <span>{t(m.complete.oversell)}</span>
          </label>
        </div>
      </Dialog>

      <ConfirmDialog
        open={dialog === 'delete'}
        onOpenChange={(next) => {
          if (!next) setDialog(null);
        }}
        title={t(m.delete.title, { number })}
        body={t(m.delete.body)}
        confirmLabel={t(m.delete.action)}
        destructive
        onConfirm={() => {
          void finish(async () => {
            await callOperation(client, draftOrderDelete, { id: draft.id });
            return `${base}/draft-orders`;
          });
        }}
      />
    </>
  );
}
