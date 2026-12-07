import { createFileRoute } from '@tanstack/react-router';
import { z } from 'zod';
import { requirePermission } from '../app/require-permission';
import { AttributePage, attributeQuery, attributesMessages } from '../features/attributes';

export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug/attributes/$attributeId')({
  validateSearch: z.object({
    tab: z.enum(['general', 'values', 'usage', 'translations', 'metadata']).optional(),
  }),
  staticData: { title: attributesMessages.title },
  beforeLoad: ({ context }) =>
    requirePermission(context, 'attributes:read', attributesMessages.title),
  loader: ({ context, params }) =>
    context.queryClient.query(
      attributeQuery(context.api, context.environmentId, params.attributeId),
    ),
  component: AttributePage,
});
