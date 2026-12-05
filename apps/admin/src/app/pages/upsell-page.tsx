import { navUiMessages } from '../../features/navigation';
import { useT } from '../../shared/i18n';
import { MessagePage } from '../components/message-page';

type UpsellPageProps = { feature: string };

/** Where a plan-gated item opens instead of the feature (BR-F25-02). F03 replaces it with the plan comparison. */
export function UpsellPage({ feature }: UpsellPageProps) {
  const t = useT();
  return (
    <MessagePage title={t(navUiMessages.upsellTitle)}>
      <p>{t(navUiMessages.upsellBody, { feature })}</p>
    </MessagePage>
  );
}
