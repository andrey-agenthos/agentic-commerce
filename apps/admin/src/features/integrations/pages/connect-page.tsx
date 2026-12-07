import { useSuspenseQuery } from '@tanstack/react-query';
import { getRouteApi, useRouter } from '@tanstack/react-router';
import { useT } from '../../../shared/i18n';
import { PageHeader } from '../../../shared/ui';
import { integrationDefinitionQuery } from '../api/queries';
import { ConnectWizard } from '../components/connect-wizard';
import { integrationsMessages as m } from '../lib/messages';

const route = getRouteApi(
  '/$orgSlug/$storeSlug/$envSlug/extensions/integrations/connect/$definitionKey',
);
const storeRoute = getRouteApi('/$orgSlug/$storeSlug/$envSlug');

/** F24 §12.2: the connect wizard of one catalog entry. */
export function ConnectPage() {
  const t = useT();
  const router = useRouter();
  const { definitionKey } = route.useParams();
  const { environmentId } = storeRoute.useRouteContext();
  const { api } = router.options.context;
  const { data: definition } = useSuspenseQuery(
    integrationDefinitionQuery(api, environmentId, definitionKey),
  );
  return (
    <>
      <PageHeader title={t(m.connectTitle, { name: definition.name })} />
      <ConnectWizard key={definition.key} definition={definition} />
    </>
  );
}
