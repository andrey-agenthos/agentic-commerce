import { createFileRoute } from '@tanstack/react-router';
import { BillingInvoicesPage } from '../features/organizations';

export const Route = createFileRoute('/o/$orgSlug/billing/invoices')({
  component: BillingInvoicesPage,
});
