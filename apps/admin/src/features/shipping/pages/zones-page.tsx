import { getRouteApi, useRouter } from '@tanstack/react-router';
import { useState } from 'react';
import { useAccess } from '../../../shared/access';
import { useT } from '../../../shared/i18n';
import { ListPage, type ListSearch } from '../../../shared/list';
import { Button } from '../../../shared/ui';
import { TestShippingPanel } from '../components/test-shipping-panel';
import { CoveragePanel } from '../components/coverage-panel';
import { ZoneTemplates } from '../components/zone-templates';
import { useEnvironment } from '../hooks/use-environment';
import { carrierMessages as cm } from '../lib/carrier-messages';
import { methodMessages as mm } from '../lib/method-messages';
import { shippingMessages as m } from '../lib/messages';
import { packageMessages as pm } from '../lib/package-messages';
import { zonesList } from '../lib/zones-list';

const route = getRouteApi('/$orgSlug/$storeSlug/$envSlug/settings/shipping/');

/** `Settings › Shipping › Zones` (F17 §12.1). */
export function ZonesPage() {
  const t = useT();
  const router = useRouter();
  const { can } = useAccess();
  const search = route.useSearch();
  const navigate = route.useNavigate();
  const { environmentId, dashboard, base } = useEnvironment();
  const [coverage, setCoverage] = useState(false);
  const [testing, setTesting] = useState(false);

  return (
    <>
      <ListPage
        definition={zonesList}
        search={search}
        onSearchChange={(patch: Partial<ListSearch>) => {
          void navigate({ search: (previous) => ({ ...previous, ...patch }) });
        }}
        environmentId={environmentId}
        environmentType={dashboard.environment.type}
        base={base}
        formatting={{
          locale: dashboard.i18n.formatting_locale,
          timeZone: dashboard.store_settings.timezone,
        }}
        channels={dashboard.channels}
        channelLocked={dashboard.channel_scope.restricted}
        onOpen={(href) => {
          void router.navigate({ href });
        }}
        headerActions={
          <>
            <Button
              onClick={() => {
                void router.navigate({ href: `${base}/settings/shipping/carriers` });
              }}
            >
              {t(cm.open)}
            </Button>
            <Button
              onClick={() => {
                void router.navigate({ href: `${base}/settings/shipping/packages` });
              }}
            >
              {t(pm.open)}
            </Button>
            <Button
              onClick={() => {
                setTesting(true);
              }}
            >
              {t(mm.test.open)}
            </Button>
            <Button
              onClick={() => {
                setCoverage(true);
              }}
            >
              {t(m.coverage.open)}
            </Button>
          </>
        }
        emptyActions={
          can('shipping:write') ? (
            <ZoneTemplates
              onPick={(template) => {
                void router.navigate({
                  href: `${base}/settings/shipping/zones/new?template=${template}`,
                });
              }}
            />
          ) : null
        }
      />
      <CoveragePanel open={coverage} onOpenChange={setCoverage} />
      {testing ? <TestShippingPanel open={testing} onOpenChange={setTesting} /> : null}
    </>
  );
}
