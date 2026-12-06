import { createFileRoute } from '@tanstack/react-router';
import { requirePermission } from '../app/require-permission';
import { TagCreatePage, tagsMessages } from '../features/tags';

export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug/tags/new')({
  staticData: { title: tagsMessages.createTitle },
  beforeLoad: ({ context }) =>
    requirePermission(context, 'tags:write', tagsMessages.createTitle),
  component: TagCreatePage,
});
