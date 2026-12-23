import { createFileRoute } from '@tanstack/react-router';
import { requirePermission } from '../app/require-permission';
import { ReviewsPage, reviewsMessages, reviewsSearchSchema } from '../features/reviews';

export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug/reviews')({
  validateSearch: reviewsSearchSchema,
  staticData: { title: reviewsMessages.title },
  beforeLoad: ({ context }) => requirePermission(context, 'reviews:read', reviewsMessages.title),
  component: ReviewsPage,
});
