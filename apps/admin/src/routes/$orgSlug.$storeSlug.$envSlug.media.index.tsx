import { createFileRoute } from '@tanstack/react-router';
import { requirePermission } from '../app/require-permission';
import { MediaLibraryPage, mediaMessages, mediaSearchSchema } from '../features/media';

export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug/media/')({
  validateSearch: mediaSearchSchema,
  staticData: { title: mediaMessages.title },
  beforeLoad: ({ context }) => requirePermission(context, 'assets:read', mediaMessages.title),
  component: MediaLibraryPage,
});
