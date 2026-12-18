import { createFileRoute } from '@tanstack/react-router';
import { requirePermission } from '../app/require-permission';
import { MenuEditorPage, contentMessages } from '../features/content';

export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug/menus/$menuId')({
  staticData: { title: contentMessages.menus.title },
  beforeLoad: ({ context }) =>
    requirePermission(context, 'menus:read', contentMessages.menus.title),
  component: MenuEditorPage,
});
