import { createFileRoute } from '@tanstack/react-router';
import { z } from 'zod';
import { requirePermission } from '../app/require-permission';
import { PageEditorPage, contentMessages, pageTypesQuery } from '../features/content';

/** `locale`: the language of the translation mode. */
const searchSchema = z.object({ locale: z.string().optional() });

export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug/pages/$pageId')({
  validateSearch: searchSchema,
  staticData: { title: contentMessages.pages.title },
  beforeLoad: ({ context }) =>
    requirePermission(context, 'pages:read', contentMessages.pages.title),
  loader: ({ context }) =>
    context.queryClient.query(pageTypesQuery(context.api, context.environmentId)),
  component: PageEditorPage,
});
