import { createFileRoute } from '@tanstack/react-router';
import { StoreNewPage } from '../features/organizations';

export const Route = createFileRoute('/o/$orgSlug/stores/new')({
  component: StoreNewPage,
});
