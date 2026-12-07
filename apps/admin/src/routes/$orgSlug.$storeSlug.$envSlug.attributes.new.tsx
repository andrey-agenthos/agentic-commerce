import { createFileRoute } from '@tanstack/react-router';
import { z } from 'zod';
import { requirePermission } from '../app/require-permission';
import { AttributeCreatePage, attributesMessages } from '../features/attributes';

const searchSchema = z.object({
  kind: z.enum(['product_type', 'page_type', 'customer_type']).optional(),
  type: z
    .enum([
      'dropdown',
      'multiselect',
      'swatch',
      'boolean',
      'plain_text',
      'rich_text',
      'numeric',
      'date',
      'date_time',
      'file',
      'url',
      'email',
      'reference',
      'multi_reference',
    ])
    .optional(),
});

export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug/attributes/new')({
  validateSearch: searchSchema,
  staticData: { title: attributesMessages.create },
  beforeLoad: ({ context }) =>
    requirePermission(context, 'attributes:write', attributesMessages.create),
  component: AttributeCreatePage,
});
