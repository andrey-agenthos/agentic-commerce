import { createFileRoute } from '@tanstack/react-router';
import { requirePermission } from '../app/require-permission';
import { TagPage, tagsMessages, tagQuery } from '../features/tags';

export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug/tags/$tagId')({
  staticData: { title: tagsMessages.title },
  beforeLoad: ({ context }) =>
    requirePermission(context, 'tags:read', tagsMessages.title),
  loader: ({ context, params }) =>
    context.queryClient.query(tagQuery(context.api, context.environmentId, params.tagId)),
  component: TagPage,
});
