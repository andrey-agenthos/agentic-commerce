import { createFileRoute } from '@tanstack/react-router';
import { requirePermission } from '../app/require-permission';
import { RuleEditPage, ruleMessages, ruleQuery } from '../features/merchandising';

export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug/merchandising/rules/$ruleId')({
  staticData: { title: ruleMessages.title },
  beforeLoad: ({ context }) => requirePermission(context, 'merchandising:read', ruleMessages.title),
  loader: ({ context, params }) =>
    context.queryClient.query(ruleQuery(context.api, context.environmentId, params.ruleId)),
  component: RuleEditPage,
});
