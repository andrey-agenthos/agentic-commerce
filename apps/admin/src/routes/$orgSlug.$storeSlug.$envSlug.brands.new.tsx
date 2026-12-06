import { createFileRoute } from '@tanstack/react-router';
import { requirePermission } from '../app/require-permission';
import { BrandCreatePage, brandsMessages } from '../features/brands';

export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug/brands/new')({
  staticData: { title: brandsMessages.createTitle },
  beforeLoad: ({ context }) =>
    requirePermission(context, 'brands:write', brandsMessages.createTitle),
  component: BrandCreatePage,
});
