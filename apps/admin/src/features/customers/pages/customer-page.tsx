import { ApiRequestError, callOperation } from '@commerce/api-client';
import {
  customerDelete,
  customerDisable,
  customerEnable,
  customerRestore,
  customerStatsRecompute,
  customerUpdate,
} from '@commerce/contracts';
import { useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import { getRouteApi, useRouter } from '@tanstack/react-router';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { can, dashboardContextQuery } from '../../dashboard';
import { CustomerPrivacyCard } from '../../data-requests';
import { StoreCreditPanel, storeCreditMessages } from '../../store-credit';
import { CustomerExemptionsCard } from '../../taxes';
import { useFormat, useT } from '../../../shared/i18n';
import {
  Button,
  ConfirmDialog,
  Dialog,
  PageHeader,
  StatusBadge,
  Tabs,
  TabsList,
  TabsTrigger,
  Input,
} from '../../../shared/ui';
import { customerQuery } from '../api/queries';
import { ActivityPanel } from '../components/activity-panel';
import { AddressesPanel } from '../components/addresses-panel';
import { customersMessages as m } from '../lib/messages';
import { customerName } from '../lib/types';

const route = getRouteApi('/$orgSlug/$storeSlug/$envSlug/customers/$customerId');
const storeRoute = getRouteApi('/$orgSlug/$storeSlug/$envSlug');

type Tab = 'activity' | 'addresses' | 'store_credit' | 'profile';
type Values = {
  email: string;
  first_name: string;
  last_name: string;
  phone: string;
  company_name: string;
  vat_id: string;
  tags: string;
  note: string;
};

const orNull = (value: string) => (value.trim() === '' ? null : value.trim());

export function CustomerPage() {
  const t = useT();
  const format = useFormat();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { customerId } = route.useParams();
  const { environmentId } = storeRoute.useRouteContext();
  const { api } = router.options.context;
  const client = { ...api, environmentId };
  const { data: customer } = useSuspenseQuery(customerQuery(api, environmentId, customerId));
  const { data: dashboard } = useSuspenseQuery(dashboardContextQuery(api, environmentId));
  const editable = customer.status === 'active' || customer.status === 'disabled';
  const canWrite = can(dashboard.permissions, 'customers:write') && editable;
  const canDelete = can(dashboard.permissions, 'customers:delete');
  const [tab, setTab] = useState<Tab>('activity');
  // F13 §12.12, §12.14: the store credit card of a registered customer.
  const showCredit = can(dashboard.permissions, 'store_credit:read') && !customer.is_guest_profile;
  const [problem, setProblem] = useState<string | null>(null);
  const [disabling, setDisabling] = useState(false);
  const [reason, setReason] = useState('');
  const [deleting, setDeleting] = useState(false);

  const { register, handleSubmit, formState } = useForm<Values>({
    defaultValues: {
      email: customer.email,
      first_name: customer.first_name ?? '',
      last_name: customer.last_name ?? '',
      phone: customer.phone ?? '',
      company_name: customer.company_name ?? '',
      vat_id: customer.vat_id ?? '',
      tags: customer.tags.join(', '),
      note: customer.note ?? '',
    },
  });

  const run = async (action: () => Promise<unknown>) => {
    setProblem(null);
    try {
      await action();
      await queryClient.invalidateQueries();
    } catch (error) {
      const first = error instanceof ApiRequestError ? error.body?.errors[0] : undefined;
      setProblem(first?.message ?? t(m.detail.actionFailed));
    }
  };

  const save = handleSubmit((values) =>
    run(() =>
      callOperation(client, customerUpdate, {
        id: customer.id,
        email: values.email.trim(),
        first_name: orNull(values.first_name),
        last_name: orNull(values.last_name),
        phone: orNull(values.phone),
        company_name: orNull(values.company_name),
        vat_id: orNull(values.vat_id),
        note: orNull(values.note),
        tags: values.tags
          .split(',')
          .map((tag) => tag.trim())
          .filter((tag) => tag !== ''),
      }),
    ),
  );

  const field = (id: keyof Values, label: string) => (
    <div className="flex flex-col gap-1">
      <label htmlFor={`customer-${id}`} className="text-sm font-medium">
        {label}
      </label>
      <Input id={`customer-${id}`} type="text" disabled={!canWrite} {...register(id)} />
    </div>
  );

  const stats = customer.stats;
  const never = t(m.stats.never);
  const segmentKey = stats.rfm.segment as keyof typeof m.stats.segments | null;
  const segment =
    segmentKey && segmentKey in m.stats.segments ? m.stats.segments[segmentKey] : null;

  return (
    <>
      <PageHeader
        title={customerName(customer)}
        actions={
          <div className="flex gap-2">
            {canWrite && customer.status === 'active' ? (
              <Button
                onClick={() => {
                  setDisabling(true);
                }}
              >
                {t(m.detail.disable)}
              </Button>
            ) : null}
            {canWrite && customer.status === 'disabled' ? (
              <Button
                onClick={() => {
                  void run(() => callOperation(client, customerEnable, { id: customer.id }));
                }}
              >
                {t(m.detail.enable)}
              </Button>
            ) : null}
            {canDelete && editable ? (
              <Button
                onClick={() => {
                  setDeleting(true);
                }}
              >
                {t(m.detail.delete)}
              </Button>
            ) : null}
            {canDelete && customer.status === 'deleted' ? (
              <Button
                onClick={() => {
                  void run(() => callOperation(client, customerRestore, { id: customer.id }));
                }}
              >
                {t(m.detail.restore)}
              </Button>
            ) : null}
          </div>
        }
      />
      <div className="grid gap-6 p-6 lg:grid-cols-[1fr_18rem]">
        <div className="flex min-w-0 flex-col gap-4">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-muted-fg text-sm">
              {t(m.detail.since, { date: format.date(customer.created_at) })}
            </span>
            {customer.is_guest_profile ? (
              <StatusBadge tone="neutral">{t(m.badges.guest)}</StatusBadge>
            ) : null}
            {customer.status !== 'active' ? (
              <StatusBadge tone={customer.status === 'disabled' ? 'warn' : 'bad'}>
                {t(m.status[customer.status])}
              </StatusBadge>
            ) : null}
          </div>
          {customer.erasure_scheduled_for ? (
            <p role="status" className="text-warn-fg text-sm">
              {t(m.detail.erasureScheduled, { date: format.date(customer.erasure_scheduled_for) })}
            </p>
          ) : null}
          {problem ? (
            <p role="alert" className="text-bad-fg text-sm">
              {problem}
            </p>
          ) : null}
          <Tabs
            value={tab}
            onValueChange={(value) => {
              setTab(value as Tab);
            }}
          >
            <TabsList>
              <TabsTrigger value="activity">{t(m.detail.tabs.activity)}</TabsTrigger>
              <TabsTrigger value="addresses">{t(m.detail.tabs.addresses)}</TabsTrigger>
              {showCredit ? (
                <TabsTrigger value="store_credit">{t(storeCreditMessages.tab)}</TabsTrigger>
              ) : null}
              <TabsTrigger value="profile">{t(m.detail.tabs.profile)}</TabsTrigger>
            </TabsList>
          </Tabs>
          {tab === 'activity' ? (
            <ActivityPanel client={client} customerId={customer.id} canWrite={canWrite} />
          ) : null}
          {tab === 'addresses' ? (
            <AddressesPanel client={client} customerId={customer.id} canWrite={canWrite} />
          ) : null}
          {tab === 'store_credit' && showCredit ? (
            <StoreCreditPanel
              client={client}
              customerId={customer.id}
              currencies={[
                ...new Set(dashboard.channels.map((channel) => channel.currency)),
              ].sort()}
              canWrite={can(dashboard.permissions, 'store_credit:write') && editable}
              canReadSettings={can(dashboard.permissions, 'discounts:read')}
            />
          ) : null}
          {tab === 'profile' ? (
            <form
              className="flex max-w-xl flex-col gap-4"
              onSubmit={(event) => {
                void save(event);
              }}
            >
              {field('email', t(m.form.email))}
              <div className="grid grid-cols-2 gap-4">
                {field('first_name', t(m.form.firstName))}
                {field('last_name', t(m.form.lastName))}
              </div>
              {field('phone', t(m.form.phone))}
              <div className="grid grid-cols-2 gap-4">
                {field('company_name', t(m.form.company))}
                {field('vat_id', t(m.form.vatId))}
              </div>
              {field('tags', t(m.form.tags))}
              {field('note', t(m.form.note))}
              {canWrite ? (
                <div>
                  <Button type="submit" variant="primary" disabled={formState.isSubmitting}>
                    {t(formState.isSubmitting ? m.form.saving : m.form.save)}
                  </Button>
                </div>
              ) : null}
            </form>
          ) : null}
        </div>
        <aside className="flex flex-col gap-4">
          <section className="border-border rounded-lg border p-3">
            <h2 className="mb-2 text-sm font-semibold">{t(m.stats.title)}</h2>
            <dl className="grid grid-cols-2 gap-y-1 text-sm">
              <dt className="text-muted-fg">{t(m.stats.orders)}</dt>
              <dd className="num text-right">{format.number(stats.orders_count)}</dd>
              <dt className="text-muted-fg">{t(m.stats.ltv)}</dt>
              <dd className="num text-right">
                {stats.ltv.currency ? format.money(stats.ltv.amount, stats.ltv.currency) : never}
              </dd>
              <dt className="text-muted-fg">{t(m.stats.aov)}</dt>
              <dd className="num text-right">
                {stats.aov.currency ? format.money(stats.aov.amount, stats.aov.currency) : never}
              </dd>
              <dt className="text-muted-fg">{t(m.stats.firstOrder)}</dt>
              <dd className="text-right">
                {stats.first_order_at ? format.date(stats.first_order_at) : never}
              </dd>
              <dt className="text-muted-fg">{t(m.stats.lastOrder)}</dt>
              <dd className="text-right">
                {stats.last_order_at ? format.date(stats.last_order_at) : never}
              </dd>
              <dt className="text-muted-fg">{t(m.stats.segment)}</dt>
              <dd className="text-right">{segment ? t(segment) : never}</dd>
              <dt className="text-muted-fg">{t(m.stats.refreshed)}</dt>
              <dd className="text-right">
                {stats.refreshed_at ? format.date(stats.refreshed_at) : never}
              </dd>
            </dl>
            {canWrite ? (
              <Button
                className="mt-2 w-full"
                onClick={() => {
                  void run(() =>
                    callOperation(client, customerStatsRecompute, { id: customer.id }),
                  );
                }}
              >
                {t(m.stats.recompute)}
              </Button>
            ) : null}
          </section>
          <section className="border-border rounded-lg border p-3 text-sm">
            <h2 className="mb-2 font-semibold">{t(m.contact.title)}</h2>
            <p>{customer.email}</p>
            <p>{customer.phone ?? t(m.contact.noPhone)}</p>
          </section>
          {can(dashboard.permissions, 'taxes:read') ? (
            <CustomerExemptionsCard
              client={client}
              customer={{ id: customer.id, name: customerName(customer) }}
              canExempt={can(dashboard.permissions, 'taxes:exempt') && editable}
            />
          ) : null}
          <CustomerPrivacyCard
            client={client}
            customer={customer}
            canExport={can(dashboard.permissions, 'customers:export')}
            canErase={can(dashboard.permissions, 'customers:erase')}
          />
        </aside>
      </div>
      <Dialog
        open={disabling}
        onOpenChange={setDisabling}
        title={t(m.detail.disableTitle)}
        description={t(m.detail.disableBody)}
        footer={
          <>
            <Button
              onClick={() => {
                setDisabling(false);
              }}
            >
              {t(m.detail.cancel)}
            </Button>
            <Button
              variant="primary"
              disabled={reason.trim() === ''}
              onClick={() => {
                setDisabling(false);
                void run(() =>
                  callOperation(client, customerDisable, {
                    id: customer.id,
                    reason: reason.trim(),
                  }),
                );
              }}
            >
              {t(m.detail.confirmDisable)}
            </Button>
          </>
        }
      >
        <label htmlFor="disable-reason" className="mb-1 block text-sm font-medium">
          {t(m.detail.disableReason)}
        </label>
        <Input
          id="disable-reason"
          value={reason}
          onChange={(event) => {
            setReason(event.target.value);
          }}
        />
      </Dialog>
      <ConfirmDialog
        open={deleting}
        onOpenChange={setDeleting}
        title={t(m.detail.deleteTitle)}
        body={t(m.detail.deleteBody)}
        confirmLabel={t(m.detail.confirmDelete)}
        destructive
        onConfirm={() => {
          setDeleting(false);
          void run(() => callOperation(client, customerDelete, { id: customer.id }));
        }}
      />
    </>
  );
}
