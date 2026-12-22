import { createFileRoute } from '@tanstack/react-router';
import { requirePermission } from '../app/require-permission';
import { SeoAuditPage, contentMessages } from '../features/content';
import { listSearchSchema } from '../shared/list';

export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug/marketing/seo/audit')({
  validateSearch: listSearchSchema,
  staticData: { title: contentMessages.audit.title },
  beforeLoad: ({ context }) => requirePermission(context, 'seo:read', contentMessages.audit.title),
  component: SeoAuditPage,
});
