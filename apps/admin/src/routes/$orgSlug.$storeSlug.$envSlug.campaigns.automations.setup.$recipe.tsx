import { RECIPE_KEYS } from '@commerce/contracts';
import { createFileRoute, notFound } from '@tanstack/react-router';
import { requirePermission } from '../app/require-permission';
import { editorMessages, RecipeSetupPage } from '../features/automations';

export const Route = createFileRoute(
  '/$orgSlug/$storeSlug/$envSlug/campaigns/automations/setup/$recipe',
)({
  params: {
    parse: ({ recipe }) => {
      const found = RECIPE_KEYS.find((key) => key === recipe);
      if (!found) throw notFound();
      return { recipe: found };
    },
  },
  staticData: { title: editorMessages.title },
  beforeLoad: ({ context }) =>
    requirePermission(context, 'automations:write', editorMessages.title),
  component: RecipeSetupPage,
});
