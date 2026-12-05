import { createFileRoute } from '@tanstack/react-router';
import { shellMessages } from '../app/messages';
import { PageHeading } from '../app/pages/page-heading';

export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug/')({
  staticData: { title: shellMessages.pages.homeTitle },
  component: function HomeRoute() {
    return <PageHeading title={shellMessages.pages.homeTitle} />;
  },
});
