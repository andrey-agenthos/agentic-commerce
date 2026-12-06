import { createFileRoute } from '@tanstack/react-router';
import { requirePermission } from '../app/require-permission';
import { ProductEditorPage, productMessages, productQuery } from '../features/products';

export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug/products/$productId/')({
  staticData: { title: productMessages.title },
  beforeLoad: ({ context }) => requirePermission(context, 'products:read', productMessages.title),
  loader: ({ context, params }) =>
    context.queryClient.query(productQuery(context.api, context.environmentId, params.productId)),
  component: function ProductRoute() {
    const { productId } = Route.useParams();
    return <ProductEditorPage productId={productId} />;
  },
});
