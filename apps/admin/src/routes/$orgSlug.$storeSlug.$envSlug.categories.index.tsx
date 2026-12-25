import { createFileRoute } from '@tanstack/react-router';
import { requirePermission } from '../app/require-permission';
import { CategoriesPage, categoriesSearchSchema, categoryMessages } from '../features/categories';
import { CategoryFacetEditor } from '../features/search-settings';

export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug/categories/')({
  validateSearch: categoriesSearchSchema,
  staticData: { title: categoryMessages.title },
  beforeLoad: ({ context }) =>
    requirePermission(context, 'categories:read', categoryMessages.title),
  component: () => <CategoriesPage filters={(id) => <CategoryFacetEditor key={id} id={id} />} />,
});
