import { createFileRoute } from '@tanstack/react-router';
import { ApiKeysPage } from '../features/organizations';

export const Route = createFileRoute('/o/$orgSlug/api-keys')({
  component: ApiKeysPage,
});
