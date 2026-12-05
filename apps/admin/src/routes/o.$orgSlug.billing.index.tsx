import { createFileRoute } from '@tanstack/react-router';
import { BillingPlanPage } from '../features/organizations';

export const Route = createFileRoute('/o/$orgSlug/billing/')({
  component: BillingPlanPage,
});
