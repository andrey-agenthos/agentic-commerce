import { createFileRoute } from '@tanstack/react-router';
import { shellMessages } from '../app/messages';
import { HomePage } from '../features/home';

export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug/')({
  staticData: { title: shellMessages.pages.homeTitle },
  component: HomePage,
});
