import { createFileRoute } from '@tanstack/react-router';
import { z } from 'zod';
import { requirePermission } from '../app/require-permission';
import { ProductTypeCreatePage, productTypesMessages } from '../features/product-types';

export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug/product-types/new')({
  // `?template=pick` opens the template picker, `?template=<key>` the preview of one template.
  validateSearch: z.object({ template: z.string().max(50).optional() }),
  staticData: { title: productTypesMessages.create },
  beforeLoad: ({ context }) =>
    requirePermission(context, 'product_types:write', productTypesMessages.create),
  component: ProductTypeCreatePage,
});
