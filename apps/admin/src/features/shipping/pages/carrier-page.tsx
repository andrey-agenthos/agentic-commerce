import { useSuspenseQuery } from '@tanstack/react-query';
import { getRouteApi } from '@tanstack/react-router';
import { carrierQuery } from '../api/queries';
import { CarrierEditor } from '../components/carrier-editor';
import { useEnvironment } from '../hooks/use-environment';

const route = getRouteApi(
  '/$orgSlug/$storeSlug/$envSlug/settings/shipping/carriers/$carrierAccountId',
);

/** `Settings › Shipping › Carriers › {account}` (F17 §12.5). */
export function CarrierPage() {
  const { carrierAccountId } = route.useParams();
  const { api, environmentId } = useEnvironment();
  const { data } = useSuspenseQuery(carrierQuery(api, environmentId, carrierAccountId));
  return <CarrierEditor key={`${data.id}:${String(data.version)}`} account={data} />;
}
