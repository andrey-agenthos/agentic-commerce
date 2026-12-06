import { createFileRoute } from '@tanstack/react-router';
import { requirePermission } from '../app/require-permission';
import { ProductsTrashPage, productMessages } from '../features/products';
import { listSearchSchema } from '../shared/list';

export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug/products/trash')({
  validateSearch: listSearchSchema,
  staticData: { title: productMessages.trashPage.title },
  beforeLoad: ({ context }) =>
    requirePermission(context, 'products:delete', productMessages.trashPage.title),
  component: ProductsTrashPage,
});
