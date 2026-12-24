import { createFileRoute } from '@tanstack/react-router';
import { requirePermission } from '../app/require-permission';
import { RulePage, ruleQuery, searchMessages } from '../features/search-settings';

export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug/settings/search/rules/$ruleId')(
  {
    staticData: { title: searchMessages.rules.title },
    beforeLoad: ({ context }) =>
      requirePermission(context, 'search_settings:read', searchMessages.rules.title),
    loader: ({ context, params }) =>
      context.queryClient.query(
        ruleQuery({ ...context.api, environmentId: context.environmentId }, params.ruleId),
      ),
    component: RulePage,
  },
);
