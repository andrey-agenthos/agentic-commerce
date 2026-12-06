import { getRouteApi, useNavigate } from '@tanstack/react-router';
import { useT } from '../../../shared/i18n';
import { PageHeader } from '../../../shared/ui';
import { SessionsList } from '../components/sessions/sessions-list';
import { accountMessages } from '../messages';

const route = getRouteApi('/account/sessions');

/** Account → Sessions (F01 §12.8): where the account is signed in. The filter is the URL's `show`. */
export function SessionsPage() {
  const t = useT();
  const { show } = route.useSearch();
  const navigate = useNavigate();
  return (
    <>
      <PageHeader title={t(accountMessages.sections.sessions)} />
      <SessionsList
        filter={show}
        onFilter={(next) => {
          void navigate({ to: '/account/sessions', search: { show: next }, replace: true });
        }}
      />
    </>
  );
}
