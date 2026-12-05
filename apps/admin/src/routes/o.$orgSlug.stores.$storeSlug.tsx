import { createFileRoute } from '@tanstack/react-router';
import { StoreDetailPage } from '../features/organizations';

export const Route = createFileRoute('/o/$orgSlug/stores/$storeSlug')({
  component: StoreDetailPage,
});
