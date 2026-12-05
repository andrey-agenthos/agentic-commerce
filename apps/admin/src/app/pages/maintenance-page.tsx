import { useT } from '../../shared/i18n';
import { MessagePage } from '../components/message-page';
import { shellMessages } from '../messages';

type MaintenancePageProps = { status: string };

/** `ENVIRONMENT_UNAVAILABLE` (suspended, maintenance, restoring). */
export function MaintenancePage({ status }: MaintenancePageProps) {
  const t = useT();
  return (
    <MessagePage title={t(shellMessages.errors.maintenanceTitle)}>
      <p>{t(shellMessages.errors.maintenanceBody, { status })}</p>
    </MessagePage>
  );
}
