import { createFileRoute } from '@tanstack/react-router';
import { requirePermission } from '../app/require-permission';
import { ProductsPage, productMessages } from '../features/products';
import { listSearchSchema } from '../shared/list';

export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug/products/')({
  validateSearch: listSearchSchema,
  staticData: { title: productMessages.title },
  beforeLoad: ({ context }) => requirePermission(context, 'products:read', productMessages.title),
  component: ProductsPage,
});
