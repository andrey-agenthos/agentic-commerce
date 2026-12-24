import { createFileRoute } from '@tanstack/react-router';
import { requirePermission } from '../app/require-permission';
import { TestShippingPage, methodMessages } from '../features/shipping';

export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug/settings/shipping/test')({
  staticData: { title: methodMessages.test.title },
  beforeLoad: ({ context }) =>
    requirePermission(context, 'shipping:read', methodMessages.test.title),
  component: TestShippingPage,
});
