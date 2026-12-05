import { createFileRoute } from '@tanstack/react-router';
import { shellMessages } from '../app/messages';
import { PageHeading } from '../app/pages/page-heading';
import { requirePermission } from '../app/require-permission';

export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug/settings/taxes')({
  staticData: { title: shellMessages.pages.taxesTitle },
  beforeLoad: ({ context }) =>
    requirePermission(context, 'taxes:read', shellMessages.pages.taxesTitle),
  component: function TaxesRoute() {
    return <PageHeading title={shellMessages.pages.taxesTitle} />;
  },
});
