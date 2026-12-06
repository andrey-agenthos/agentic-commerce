import { createFileRoute } from '@tanstack/react-router';
import { z } from 'zod';
import { requirePermission } from '../app/require-permission';
import { ProductCreatePage, editorMessages } from '../features/products';

export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug/products/new')({
  validateSearch: z.object({ type: z.string().min(1).max(100).optional() }),
  staticData: { title: editorMessages.newTitle },
  beforeLoad: ({ context }) =>
    requirePermission(context, 'products:write', editorMessages.newTitle),
  component: ProductCreatePage,
});
