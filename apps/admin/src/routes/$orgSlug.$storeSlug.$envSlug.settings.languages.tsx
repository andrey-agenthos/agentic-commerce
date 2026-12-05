import { createFileRoute } from '@tanstack/react-router';
import { requirePermission } from '../app/require-permission';
import { LanguagesPage, languageMessages, languagesQuery } from '../features/languages';

export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug/settings/languages')({
  staticData: { title: languageMessages.title },
  beforeLoad: ({ context }) => requirePermission(context, 'settings:read', languageMessages.title),
  loader: ({ context }) =>
    context.queryClient.query(languagesQuery(context.api, context.environmentId)),
  component: LanguagesPage,
});
