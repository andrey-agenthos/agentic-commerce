import { createFileRoute } from '@tanstack/react-router';
import { requirePermission } from '../app/require-permission';
import { CategoriesPage, categoryMessages } from '../features/categories';
import { listSearchSchema } from '../shared/list';

export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug/categories/')({
  validateSearch: listSearchSchema,
  staticData: { title: categoryMessages.title },
  beforeLoad: ({ context }) =>
    requirePermission(context, 'categories:read', categoryMessages.title),
  component: CategoriesPage,
});
