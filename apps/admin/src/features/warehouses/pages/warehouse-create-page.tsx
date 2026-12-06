import { ApiRequestError, callOperation } from '@commerce/api-client';
import { warehouseCreate } from '@commerce/contracts';
import { getRouteApi, useRouter } from '@tanstack/react-router';
import { useState } from 'react';
import { useT } from '../../../shared/i18n';
import { PageHeader } from '../../../shared/ui';
import { WarehouseForm, type WarehousePayload } from '../components/warehouse-form';
import { warehousesMessages as m } from '../lib/messages';

const storeRoute = getRouteApi('/$orgSlug/$storeSlug/$envSlug');

export function WarehouseCreatePage() {
  const t = useT();
  const router = useRouter();
  const params = storeRoute.useParams();
  const { environmentId } = storeRoute.useRouteContext();
  const { api } = router.options.context;
  const [problem, setProblem] = useState<string | null>(null);

  const create = async (payload: WarehousePayload) => {
    setProblem(null);
    try {
      const created = await callOperation({ ...api, environmentId }, warehouseCreate, {
        ...payload,
        address: payload.address as { street_address_1: string; city: string; country: string },
      });
      await router.navigate({
        to: '/$orgSlug/$storeSlug/$envSlug/settings/warehouses/$warehouseId',
        params: { ...params, warehouseId: created.id },
      });
    } catch (error) {
      const first = error instanceof ApiRequestError ? error.body?.errors[0] : undefined;
      setProblem(first?.field ? `${first.field}: ${first.message}` : t(m.form.failed));
    }
  };

  return (
    <>
      <PageHeader title={t(m.createTitle)} />
      <div className="p-6">
        {problem ? (
          <p role="alert" className="text-bad-fg mb-4 text-sm">
            {problem}
          </p>
        ) : null}
        <WarehouseForm onSubmit={create} />
      </div>
    </>
  );
}
