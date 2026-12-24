import { ApiRequestError, callOperation } from '@commerce/api-client';
import {
  warehouseApplyHolidayTemplate,
  warehouseDelete,
  warehouseSetActive,
  warehouseUpdate,
} from '@commerce/contracts';
import { useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import { getRouteApi, useRouter } from '@tanstack/react-router';
import { useState } from 'react';
import { can, dashboardContextQuery } from '../../dashboard';
import { useFormat, useT } from '../../../shared/i18n';
import { Button, ConfirmDialog, PageHeader, StatusBadge } from '../../../shared/ui';
import { warehouseQuery } from '../api/queries';
import { WarehouseForm, type WarehousePayload } from '../components/warehouse-form';
import { warehousesMessages as m } from '../lib/messages';

const route = getRouteApi('/$orgSlug/$storeSlug/$envSlug/settings/warehouses/$warehouseId');
const storeRoute = getRouteApi('/$orgSlug/$storeSlug/$envSlug');

export function WarehousePage() {
  const t = useT();
  const format = useFormat();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { warehouseId, ...params } = route.useParams();
  const { environmentId } = storeRoute.useRouteContext();
  const { api } = router.options.context;
  const client = { ...api, environmentId };
  const { data: warehouse } = useSuspenseQuery(warehouseQuery(api, environmentId, warehouseId));
  const { data: dashboard } = useSuspenseQuery(dashboardContextQuery(api, environmentId));
  const canWrite = can(dashboard.permissions, 'warehouses:write');
  const canDelete = can(dashboard.permissions, 'warehouses:delete');
  const [problem, setProblem] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);

  const run = async (action: () => Promise<unknown>) => {
    setProblem(null);
    try {
      await action();
      await queryClient.invalidateQueries();
    } catch (error) {
      const first = error instanceof ApiRequestError ? error.body?.errors[0] : undefined;
      const blockers = (first?.details as { blockers?: { type: string }[] } | undefined)?.blockers;
      setProblem(
        blockers
          ? t(m.detail.blocked, { blockers: blockers.map((b) => b.type).join(', ') })
          : (first?.message ?? t(m.detail.actionFailed)),
      );
    }
  };

  const save = (payload: WarehousePayload) =>
    run(() =>
      callOperation(client, warehouseUpdate, {
        id: warehouse.id,
        expected_version: warehouse.version,
        ...payload,
        address: payload.address as { street_address_1: string; city: string; country: string },
      }),
    );

  const country = (warehouse.country ?? '').toUpperCase();
  const year = new Date().getFullYear();

  return (
    <>
      <PageHeader
        title={warehouse.name}
        actions={
          <div className="flex gap-2">
            {canWrite ? (
              <Button
                onClick={() => {
                  void run(() =>
                    callOperation(client, warehouseSetActive, {
                      id: warehouse.id,
                      is_active: !warehouse.is_active,
                    }),
                  );
                }}
              >
                {t(warehouse.is_active ? m.detail.deactivate : m.detail.activate)}
              </Button>
            ) : null}
            {canDelete ? (
              <Button
                onClick={() => {
                  setDeleting(true);
                }}
              >
                {t(m.detail.delete)}
              </Button>
            ) : null}
          </div>
        }
      />
      <div className="flex flex-col gap-4 p-6">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-muted-fg text-sm">
            {t(m.detail.since, { date: format.date(warehouse.created_at) })}
          </span>
          {warehouse.is_active ? null : (
            <StatusBadge tone="warn">{t(m.detail.inactive)}</StatusBadge>
          )}
          {warehouse.is_private ? (
            <StatusBadge tone="neutral">{t(m.detail.private)}</StatusBadge>
          ) : null}
          {warehouse.click_and_collect_option === 'disabled' ? null : (
            <StatusBadge tone="info">{t(m.detail.pickup)}</StatusBadge>
          )}
        </div>
        {problem ? (
          <p role="alert" className="text-bad-fg text-sm">
            {problem}
          </p>
        ) : null}
        <WarehouseForm
          key={warehouse.version}
          warehouse={warehouse}
          readOnly={!canWrite}
          onSubmit={save}
        />
        <section className="surface-card max-w-2xl p-5">
          <h2 className="mb-2 text-sm font-semibold">{t(m.detail.holidays)}</h2>
          {warehouse.holidays.length === 0 ? (
            <p className="text-muted-fg text-sm">{t(m.detail.noHolidays)}</p>
          ) : (
            <ul className="text-sm">
              {warehouse.holidays.map((holiday) => (
                <li key={String(holiday['date'] ?? holiday['month_day'])} className="num">
                  {t(m.detail.holidayRow, {
                    date: String(holiday['date'] ?? holiday['month_day']),
                    name: String(holiday['name']),
                  })}
                </li>
              ))}
            </ul>
          )}
          {canWrite && country !== '' ? (
            <Button
              className="mt-2"
              onClick={() => {
                void run(() =>
                  callOperation(client, warehouseApplyHolidayTemplate, {
                    id: warehouse.id,
                    country,
                    year,
                  }),
                );
              }}
            >
              {t(m.detail.applyTemplate, { country, year: String(year) })}
            </Button>
          ) : null}
        </section>
      </div>
      <ConfirmDialog
        open={deleting}
        onOpenChange={setDeleting}
        title={t(m.detail.deleteTitle)}
        body={t(m.detail.deleteBody)}
        confirmLabel={t(m.detail.confirmDelete)}
        destructive
        onConfirm={() => {
          setDeleting(false);
          void run(async () => {
            await callOperation(client, warehouseDelete, { id: warehouse.id });
            await router.navigate({
              to: '/$orgSlug/$storeSlug/$envSlug/settings/warehouses',
              params,
              search: {},
            });
          });
        }}
      />
    </>
  );
}
