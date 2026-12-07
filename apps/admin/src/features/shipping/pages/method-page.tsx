import { useSuspenseQuery } from '@tanstack/react-query';
import { getRouteApi, useRouter } from '@tanstack/react-router';
import { methodQuery, zoneQuery } from '../api/queries';
import { MethodEditor } from '../components/method-editor';

const route = getRouteApi(
  '/$orgSlug/$storeSlug/$envSlug/settings/shipping/zones/$zoneId/methods/$methodId',
);
const storeRoute = getRouteApi('/$orgSlug/$storeSlug/$envSlug');

/** `Settings › Shipping › Zones › {zone} › {method}` (F17 §12.4). */
export function MethodPage() {
  const router = useRouter();
  const { zoneId, methodId } = route.useParams();
  const { environmentId } = storeRoute.useRouteContext();
  const { api } = router.options.context;
  const zone = useSuspenseQuery(zoneQuery(api, environmentId, zoneId));
  const method = useSuspenseQuery(methodQuery(api, environmentId, methodId));
  return <MethodEditor key={method.data.id} method={method.data} zone={zone.data} />;
}
