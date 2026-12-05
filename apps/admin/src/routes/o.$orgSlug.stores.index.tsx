import { createFileRoute } from '@tanstack/react-router';
import { StoresPage } from '../features/organizations';

export const Route = createFileRoute('/o/$orgSlug/stores/')({
  component: StoresPage,
});
