import { useSuspenseQuery } from '@tanstack/react-query';
import { getRouteApi, useRouter } from '@tanstack/react-router';
import { zoneQuery } from '../api/queries';
import { ZoneEditor } from '../components/zone-editor';

const route = getRouteApi('/$orgSlug/$storeSlug/$envSlug/settings/shipping/zones/$zoneId/');
const storeRoute = getRouteApi('/$orgSlug/$storeSlug/$envSlug');

/** `Settings › Shipping › Zones › {zone}` (F17 §12.2). */
export function ZonePage() {
  const router = useRouter();
  const { zoneId } = route.useParams();
  const { environmentId } = storeRoute.useRouteContext();
  const { api } = router.options.context;
  const { data } = useSuspenseQuery(zoneQuery(api, environmentId, zoneId));
  return <ZoneEditor key={data.id} zone={data} />;
}
