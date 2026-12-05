import { createFileRoute } from '@tanstack/react-router';
import { BillingUsagePage } from '../features/organizations';

export const Route = createFileRoute('/o/$orgSlug/billing/usage')({
  component: BillingUsagePage,
});
