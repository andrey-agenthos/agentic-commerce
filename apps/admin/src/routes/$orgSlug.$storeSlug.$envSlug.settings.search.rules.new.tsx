import { createFileRoute } from '@tanstack/react-router';
import { requirePermission } from '../app/require-permission';
import { NewRulePage, searchMessages } from '../features/search-settings';

export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug/settings/search/rules/new')({
  staticData: { title: searchMessages.editor.newTitle },
  beforeLoad: ({ context }) =>
    requirePermission(context, 'search_settings:write', searchMessages.rules.title),
  component: NewRulePage,
});
