import { createFileRoute } from '@tanstack/react-router';
import { requirePermission } from '../app/require-permission';
import { CategoryCreatePage, categoryMessages } from '../features/categories';

export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug/categories/new')({
  staticData: { title: categoryMessages.createTitle },
  beforeLoad: ({ context }) =>
    requirePermission(context, 'categories:write', categoryMessages.createTitle),
  component: CategoryCreatePage,
});
