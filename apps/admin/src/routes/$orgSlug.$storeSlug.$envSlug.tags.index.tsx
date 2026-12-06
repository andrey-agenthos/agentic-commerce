import { createFileRoute } from '@tanstack/react-router';
import { requirePermission } from '../app/require-permission';
import { TagsPage, tagsMessages } from '../features/tags';
import { listSearchSchema } from '../shared/list';

export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug/tags/')({
  validateSearch: listSearchSchema,
  staticData: { title: tagsMessages.title },
  beforeLoad: ({ context }) =>
    requirePermission(context, 'tags:read', tagsMessages.title),
  component: TagsPage,
});
