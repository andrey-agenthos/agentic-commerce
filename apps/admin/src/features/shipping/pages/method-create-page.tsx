import { useSuspenseQuery } from '@tanstack/react-query';
import { getRouteApi, useRouter } from '@tanstack/react-router';
import { zoneQuery } from '../api/queries';
import { MethodEditor } from '../components/method-editor';
import { draftMethod } from '../lib/method-form';

const route = getRouteApi(
  '/$orgSlug/$storeSlug/$envSlug/settings/shipping/zones/$zoneId/methods/new',
);
const storeRoute = getRouteApi('/$orgSlug/$storeSlug/$envSlug');

/** `Settings › Shipping › Zones › {zone} › New method` (F17 §12.4). */
export function MethodCreatePage() {
  const router = useRouter();
  const { zoneId } = route.useParams();
  const { environmentId } = storeRoute.useRouteContext();
  const { api } = router.options.context;
  const { data } = useSuspenseQuery(zoneQuery(api, environmentId, zoneId));
  return <MethodEditor key={data.id} method={draftMethod(data.id)} zone={data} />;
}
