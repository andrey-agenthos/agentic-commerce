import { createFileRoute } from '@tanstack/react-router';
import { z } from 'zod';
import { requirePermission } from '../app/require-permission';
import { TranslationListPage, translationMessages } from '../features/translations';

const searchSchema = z.object({
  locale: z.string().optional(),
  state: z.string().optional(),
  q: z.string().optional(),
  after: z.string().optional(),
});

export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug/translations/$entityType/')({
  validateSearch: searchSchema,
  staticData: { title: translationMessages.title },
  beforeLoad: ({ context }) =>
    requirePermission(context, 'translations:read', translationMessages.title),
  component: TranslationListPage,
});
