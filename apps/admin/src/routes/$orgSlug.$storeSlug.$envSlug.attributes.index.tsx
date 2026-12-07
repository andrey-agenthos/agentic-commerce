import { createFileRoute, redirect } from '@tanstack/react-router';
import { z } from 'zod';
import { requirePermission } from '../app/require-permission';
import { AttributesPage, attributesMessages, kindOfParam } from '../features/attributes';
import { encodeFilter, listSearchSchema } from '../shared/list';

export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug/attributes/')({
  // `?type=product|page|customer` is the navigation's shortcut for the "used for" filter.
  validateSearch: listSearchSchema.extend({ type: z.string().optional() }),
  staticData: { title: attributesMessages.title },
  beforeLoad: async ({ context, search, params }) => {
    await requirePermission(context, 'attributes:read', attributesMessages.title);
    const kind = kindOfParam(search.type);
    if (search.type !== undefined) {
      const rest = { ...search, type: undefined };
      throw redirect({
        to: '/$orgSlug/$storeSlug/$envSlug/attributes',
        params,
        search: {
          ...rest,
          ...(kind && rest.filter === undefined
            ? { filter: encodeFilter([{ field: 'attribute_type', op: 'in', value: [kind] }]) }
            : {}),
        },
        replace: true,
      });
    }
  },
  component: AttributesPage,
});
