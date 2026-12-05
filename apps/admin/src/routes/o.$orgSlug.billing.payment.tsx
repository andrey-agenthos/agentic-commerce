import { createFileRoute } from '@tanstack/react-router';
import { BillingPaymentPage } from '../features/organizations';

export const Route = createFileRoute('/o/$orgSlug/billing/payment')({
  component: BillingPaymentPage,
});
