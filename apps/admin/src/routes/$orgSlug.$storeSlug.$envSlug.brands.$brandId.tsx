import { createFileRoute } from '@tanstack/react-router';
import { requirePermission } from '../app/require-permission';
import { BrandPage, brandsMessages, brandQuery } from '../features/brands';

export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug/brands/$brandId')({
  staticData: { title: brandsMessages.title },
  beforeLoad: ({ context }) =>
    requirePermission(context, 'brands:read', brandsMessages.title),
  loader: ({ context, params }) =>
    context.queryClient.query(brandQuery(context.api, context.environmentId, params.brandId)),
  component: BrandPage,
});
