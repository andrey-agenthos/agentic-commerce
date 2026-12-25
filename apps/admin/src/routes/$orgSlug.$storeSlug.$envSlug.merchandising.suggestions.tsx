import { createFileRoute } from '@tanstack/react-router';
import { requirePermission } from '../app/require-permission';
import {
  SuggestionsPage,
  suggestionMessages,
  suggestionsSearchSchema,
} from '../features/merchandising';

export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug/merchandising/suggestions')({
  validateSearch: suggestionsSearchSchema,
  staticData: { title: suggestionMessages.title },
  beforeLoad: ({ context }) =>
    requirePermission(context, 'merchandising:read', suggestionMessages.title),
  component: SuggestionsPage,
});
