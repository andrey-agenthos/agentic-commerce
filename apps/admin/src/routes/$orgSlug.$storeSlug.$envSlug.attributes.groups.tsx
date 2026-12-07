import { createFileRoute } from '@tanstack/react-router';
import { requirePermission } from '../app/require-permission';
import {
  AttributeGroupsPage,
  attributeGroupsQuery,
  attributesMessages,
} from '../features/attributes';

export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug/attributes/groups')({
  staticData: { title: attributesMessages.manageGroups },
  beforeLoad: ({ context }) =>
    requirePermission(context, 'attributes:read', attributesMessages.manageGroups),
  loader: ({ context }) =>
    context.queryClient.query(attributeGroupsQuery(context.api, context.environmentId)),
  component: AttributeGroupsPage,
});
