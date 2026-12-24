import { createFileRoute } from '@tanstack/react-router';
import { requirePermission } from '../app/require-permission';
import {
  PlacementCreatePage,
  placementMessages,
  placementNewSearchSchema,
} from '../features/merchandising';

export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug/merchandising/placements/new')({
  validateSearch: placementNewSearchSchema,
  staticData: { title: placementMessages.newTitle },
  beforeLoad: ({ context }) =>
    requirePermission(context, 'merchandising:write', placementMessages.newTitle),
  component: PlacementCreatePage,
});
