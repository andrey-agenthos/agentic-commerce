import { createFileRoute } from '@tanstack/react-router';
import { NotFoundPage } from '../app/pages/not-found-page';

export const Route = createFileRoute('/o/$orgSlug/$')({
  component: NotFoundPage,
});
