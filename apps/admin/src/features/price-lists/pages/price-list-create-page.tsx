import { ApiRequestError, callOperation } from '@commerce/api-client';
import { priceListCreate } from '@commerce/contracts';
import { useSuspenseQuery } from '@tanstack/react-query';
import { getRouteApi, useRouter } from '@tanstack/react-router';
import { useState } from 'react';
import { dashboardContextQuery } from '../../dashboard';
import { useT } from '../../../shared/i18n';
import { PageHeader } from '../../../shared/ui';
import { GeneralForm, type GeneralPayload } from '../components/general-form';
import { priceListMessages as m } from '../lib/messages';

const storeRoute = getRouteApi('/$orgSlug/$storeSlug/$envSlug');

export function PriceListCreatePage() {
  const t = useT();
  const router = useRouter();
  const params = storeRoute.useParams();
  const { environmentId } = storeRoute.useRouteContext();
  const { api } = router.options.context;
  const { data: dashboard } = useSuspenseQuery(dashboardContextQuery(api, environmentId));
  const [problem, setProblem] = useState<string | null>(null);

  const create = async (payload: GeneralPayload) => {
    setProblem(null);
    try {
      const created = await callOperation({ ...api, environmentId }, priceListCreate, payload);
      await router.navigate({
        to: '/$orgSlug/$storeSlug/$envSlug/price-lists/$priceListId',
        params: { ...params, priceListId: created.id },
        search: {},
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
        <GeneralForm channels={dashboard.channels} onSubmit={create} />
      </div>
    </>
  );
}
