import { createFileRoute } from '@tanstack/react-router';
import { requirePermission } from '../app/require-permission';
import { ProductTypePage, productTypeQuery, productTypesMessages } from '../features/product-types';

export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug/product-types/$productTypeId')({
  staticData: { title: productTypesMessages.title },
  beforeLoad: ({ context }) =>
    requirePermission(context, 'product_types:read', productTypesMessages.title),
  loader: ({ context, params }) =>
    context.queryClient.query(
      productTypeQuery(context.api, context.environmentId, params.productTypeId),
    ),
  component: ProductTypePage,
});
