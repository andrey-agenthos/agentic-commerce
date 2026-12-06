import { createFileRoute } from '@tanstack/react-router';
import { requirePermission } from '../app/require-permission';
import { CategoryPage, categoryMessages, categoryQuery } from '../features/categories';

export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug/categories/$categoryId')({
  staticData: { title: categoryMessages.title },
  beforeLoad: ({ context }) =>
    requirePermission(context, 'categories:read', categoryMessages.title),
  loader: ({ context, params }) =>
    context.queryClient.query(categoryQuery(context.api, context.environmentId, params.categoryId)),
  component: CategoryPage,
});
