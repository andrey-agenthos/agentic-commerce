import { createFileRoute, redirect } from '@tanstack/react-router';

// F19 §12.0.3: audiences live in the Campaigns area; the Marketing item *Audiences* leads there.
export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug/segments')({
  beforeLoad: ({ params }) => {
    throw redirect({
      to: '/$orgSlug/$storeSlug/$envSlug/campaigns',
      params,
      search: { tab: 'audiences' },
    });
  },
});
