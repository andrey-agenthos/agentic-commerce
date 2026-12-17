import { createFileRoute } from '@tanstack/react-router';
import { requirePermission } from '../app/require-permission';
import {
  TemplateEditorPage,
  templateQuery,
  templatesMessages,
} from '../features/message-templates';

export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug/templates/$templateId')({
  staticData: { title: templatesMessages.title },
  beforeLoad: ({ context }) =>
    requirePermission(context, 'templates:read', templatesMessages.title),
  loader: ({ context, params }) =>
    context.queryClient.query(templateQuery(context.api, context.environmentId, params.templateId)),
  component: TemplateEditorPage,
});
