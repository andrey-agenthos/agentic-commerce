import { createFileRoute, redirect } from '@tanstack/react-router';

// The sidebar's "Explore" item (F25 §12.2): the catalog tab of the integrations page.
export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug/extensions/explore')({
  beforeLoad: ({ params }) => {
    throw redirect({
      to: '/$orgSlug/$storeSlug/$envSlug/extensions/integrations',
      params,
    });
  },
});
