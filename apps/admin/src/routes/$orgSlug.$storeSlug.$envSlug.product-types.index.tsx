import { createFileRoute } from '@tanstack/react-router';
import { requirePermission } from '../app/require-permission';
import { ProductTypesPage, productTypesMessages } from '../features/product-types';
import { listSearchSchema } from '../shared/list';

export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug/product-types/')({
  validateSearch: listSearchSchema,
  staticData: { title: productTypesMessages.title },
  beforeLoad: ({ context }) =>
    requirePermission(context, 'product_types:read', productTypesMessages.title),
  component: ProductTypesPage,
});
