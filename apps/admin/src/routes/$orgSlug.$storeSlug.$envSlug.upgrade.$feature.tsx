import { createFileRoute } from '@tanstack/react-router';
import { shellMessages } from '../app/messages';
import { UpsellPage } from '../app/pages/upsell-page';

export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug/upgrade/$feature')({
  staticData: { title: shellMessages.pages.upgradeTitle },
  component: function UpgradeRoute() {
    const { feature } = Route.useParams();
    return <UpsellPage feature={feature} />;
  },
});
