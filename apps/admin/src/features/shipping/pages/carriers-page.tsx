import { getRouteApi, useRouter } from '@tanstack/react-router';
import { useState } from 'react';
import { useAccess } from '../../../shared/access';
import { useT } from '../../../shared/i18n';
import { ListPage, type ListSearch } from '../../../shared/list';
import { Button } from '../../../shared/ui';
import { ConnectCarrierDialog } from '../components/connect-carrier-dialog';
import { useEnvironment } from '../hooks/use-environment';
import { carrierMessages as m } from '../lib/carrier-messages';
import { carriersList } from '../lib/carriers-list';

const route = getRouteApi('/$orgSlug/$storeSlug/$envSlug/settings/shipping/carriers/');

/** `Settings › Shipping › Carriers` (F17 §12.5). */
export function CarriersPage() {
  const t = useT();
  const router = useRouter();
  const { can } = useAccess();
  const search = route.useSearch();
  const navigate = route.useNavigate();
  const { environmentId, dashboard, base } = useEnvironment();
  const [connecting, setConnecting] = useState(false);
  const connect = can('shipping:carriers') ? (
    <Button
      variant="primary"
      onClick={() => {
        setConnecting(true);
      }}
    >
      {t(m.connect)}
    </Button>
  ) : null;

  return (
    <>
      <ListPage
        definition={carriersList}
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
        headerActions={connect}
        emptyActions={connect}
      />
      {connecting ? <ConnectCarrierDialog open={connecting} onOpenChange={setConnecting} /> : null}
    </>
  );
}
