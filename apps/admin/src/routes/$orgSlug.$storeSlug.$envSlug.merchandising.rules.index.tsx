import { createFileRoute } from '@tanstack/react-router';
import { requirePermission } from '../app/require-permission';
import { RulesPage, ruleMessages, rulesSearchSchema } from '../features/merchandising';

export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug/merchandising/rules/')({
  validateSearch: rulesSearchSchema,
  staticData: { title: ruleMessages.title },
  beforeLoad: ({ context }) => requirePermission(context, 'merchandising:read', ruleMessages.title),
  component: RulesPage,
});
