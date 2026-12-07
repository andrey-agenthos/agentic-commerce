import { useSuspenseQuery } from '@tanstack/react-query';
import { getRouteApi } from '@tanstack/react-router';
import { countriesQuery } from '../api/queries';
import { ZoneEditor } from '../components/zone-editor';
import { useEnvironment } from '../hooks/use-environment';
import { shippingMessages as m } from '../lib/messages';
import { draftZone, type ZoneTemplate } from '../lib/zone-form';
import { useT } from '../../../shared/i18n';

const route = getRouteApi('/$orgSlug/$storeSlug/$envSlug/settings/shipping/zones/new');

/** The European Union template needs the member list of the reference data. */
function EuTemplate() {
  const t = useT();
  const { api, environmentId, dashboard } = useEnvironment();
  const { data } = useSuspenseQuery(countriesQuery(api, environmentId, dashboard.i18n.language));
  const members = data.items.filter((country) => country.is_eu_member).map((c) => c.code);
  return <ZoneEditor zone={draftZone('eu', members, t(m.templates.eu))} />;
}

/** `Settings › Shipping › Zones › New`, optionally prefilled from a template (F17 §12.1). */
export function ZoneCreatePage() {
  const t = useT();
  const { template } = route.useSearch();
  if (template === 'eu') return <EuTemplate />;
  const picked: ZoneTemplate | undefined = template;
  return (
    <ZoneEditor
      key={template ?? 'blank'}
      zone={draftZone(picked, [], picked ? t(m.templates[picked]) : '')}
    />
  );
}
