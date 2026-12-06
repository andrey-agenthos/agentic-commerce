import { createFileRoute } from '@tanstack/react-router';
import { requirePermission } from '../app/require-permission';
import { BrandsPage, brandsMessages } from '../features/brands';
import { listSearchSchema } from '../shared/list';

export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug/brands/')({
  validateSearch: listSearchSchema,
  staticData: { title: brandsMessages.title },
  beforeLoad: ({ context }) =>
    requirePermission(context, 'brands:read', brandsMessages.title),
  component: BrandsPage,
});
