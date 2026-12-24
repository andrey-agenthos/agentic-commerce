import { createFileRoute } from '@tanstack/react-router';
import { requirePermission } from '../app/require-permission';
import {
  PlacementsPage,
  placementMessages,
  placementsSearchSchema,
} from '../features/merchandising';

export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug/merchandising/placements/')({
  validateSearch: placementsSearchSchema,
  staticData: { title: placementMessages.title },
  beforeLoad: ({ context }) =>
    requirePermission(context, 'merchandising:read', placementMessages.title),
  component: PlacementsPage,
});
