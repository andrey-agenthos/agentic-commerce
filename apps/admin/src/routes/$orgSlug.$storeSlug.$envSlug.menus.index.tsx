import { createFileRoute } from '@tanstack/react-router';
import { requirePermission } from '../app/require-permission';
import { MenusPage, contentMessages } from '../features/content';
import { listSearchSchema } from '../shared/list';

export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug/menus/')({
  validateSearch: listSearchSchema,
  staticData: { title: contentMessages.menus.title },
  beforeLoad: ({ context }) =>
    requirePermission(context, 'menus:read', contentMessages.menus.title),
  component: MenusPage,
});
