import { createFileRoute } from '@tanstack/react-router';
import { z } from 'zod';
import { requirePermission } from '../app/require-permission';
import { TranslationEditorPage, translationMessages } from '../features/translations';

const searchSchema = z.object({ locale: z.string().optional() });

export const Route = createFileRoute(
  '/$orgSlug/$storeSlug/$envSlug/translations/$entityType/$entityId',
)({
  validateSearch: searchSchema,
  staticData: { title: translationMessages.title },
  beforeLoad: ({ context }) =>
    requirePermission(context, 'translations:read', translationMessages.title),
  component: TranslationEditorPage,
});
