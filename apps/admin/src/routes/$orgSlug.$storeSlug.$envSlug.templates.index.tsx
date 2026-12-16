import { createFileRoute } from '@tanstack/react-router';
import { z } from 'zod';
import { requirePermission } from '../app/require-permission';
import {
  TEMPLATE_TABS,
  TemplatesPage,
  templatesMessages,
  templatesQuery,
} from '../features/message-templates';

export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug/templates/')({
  validateSearch: z.object({ tab: z.enum(TEMPLATE_TABS).catch('email') }),
  staticData: { title: templatesMessages.title },
  loaderDeps: ({ search }) => ({ tab: search.tab }),
  beforeLoad: ({ context }) =>
    requirePermission(context, 'templates:read', templatesMessages.title),
  loader: ({ context, deps }) =>
    context.queryClient.query(templatesQuery(context.api, context.environmentId, deps.tab)),
  component: TemplatesPage,
});
