import { createFileRoute } from '@tanstack/react-router';
import { requirePermission } from '../app/require-permission';
import { RuleCreatePage, ruleMessages, ruleNewSearchSchema } from '../features/merchandising';

export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug/merchandising/rules/new')({
  validateSearch: ruleNewSearchSchema,
  staticData: { title: ruleMessages.newTitle },
  beforeLoad: ({ context }) =>
    requirePermission(context, 'merchandising:write', ruleMessages.newTitle),
  component: RuleCreatePage,
});
