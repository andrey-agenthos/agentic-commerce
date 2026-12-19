import { createFileRoute } from '@tanstack/react-router';
import { z } from 'zod';
import { requirePermission } from '../app/require-permission';
import { SEO_TABS, SeoSettingsPage, contentMessages, seoSettingsQuery } from '../features/content';

export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug/settings/seo')({
  staticData: { title: contentMessages.seo.title },
  validateSearch: z.object({ tab: z.enum(SEO_TABS).catch('general') }),
  beforeLoad: ({ context }) => requirePermission(context, 'seo:read', contentMessages.seo.title),
  loader: ({ context }) =>
    context.queryClient.query(seoSettingsQuery(context.api, context.environmentId)),
  component: SeoSettingsPage,
});
