import { createFileRoute, redirect } from '@tanstack/react-router';

// The sidebar's "Installed" item (F25 §12.2): the connections tab of the integrations page.
export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug/extensions/')({
  beforeLoad: ({ params }) => {
    throw redirect({
      to: '/$orgSlug/$storeSlug/$envSlug/extensions/integrations',
      params,
      search: { tab: 'connections' },
    });
  },
});
