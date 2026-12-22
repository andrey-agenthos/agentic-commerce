import {
  compileRecipe,
  RECIPE_EMAILS,
  type AnyRecipeSettings,
  type JourneyGraph,
  type RecipeEmail,
  type RecipeKey,
  type RecipeState,
} from '@commerce/contracts';

/** Stands for the email or discount the setup will create. */
export const NEW_EMAIL = 'new:';
export const NEW_DISCOUNT = 'new';

/**
 * What the setup answers will build, by the rule the server compiles them with, so the canvas can
 * show it before anything is saved. Saved emails and the discount already made keep their ids.
 */
export function setupPreview(
  recipe: RecipeKey,
  settings: AnyRecipeSettings,
  state: RecipeState,
  saved: JourneyGraph | null,
) {
  const templates = Object.fromEntries(
    (RECIPE_EMAILS[recipe] as readonly RecipeEmail[]).map((email) => [
      email,
      state.templates[email] ?? `${NEW_EMAIL}${email}`,
    ]),
  );
  // A discount the setup created stays while the percent asked for is the same.
  const samePercent =
    'discount_percent' in settings &&
    state.settings?.['discount_percent'] === settings.discount_percent;
  const made = samePercent
    ? saved?.nodes.find((node) => node.type === 'issue_coupon')?.config['voucher_id']
    : undefined;
  const chosen = 'voucher_id' in settings ? settings.voucher_id : null;
  return compileRecipe(recipe, settings as never, {
    templates,
    voucherId: chosen ?? (typeof made === 'string' ? made : NEW_DISCOUNT),
    topicId: 'preview',
    segmentId: 'preview',
  });
}
