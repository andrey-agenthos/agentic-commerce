import { createFileRoute } from '@tanstack/react-router';
import { requirePermission } from '../app/require-permission';
import {
  VariantPage,
  productMessages,
  productQuery,
  variantMessages,
  variantQuery,
} from '../features/products';

export const Route = createFileRoute(
  '/$orgSlug/$storeSlug/$envSlug/products/$productId/variants/$variantId',
)({
  staticData: { title: variantMessages.page.title },
  beforeLoad: ({ context }) => requirePermission(context, 'products:read', productMessages.title),
  loader: async ({ context, params }) => {
    await Promise.all([
      context.queryClient.query(productQuery(context.api, context.environmentId, params.productId)),
      context.queryClient.query(variantQuery(context.api, context.environmentId, params.variantId)),
    ]);
  },
  component: function VariantRoute() {
    const { productId, variantId } = Route.useParams();
    return <VariantPage productId={productId} variantId={variantId} />;
  },
});
