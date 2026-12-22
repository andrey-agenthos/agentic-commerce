// F19 §8.15.0: every ready-made automation compiles to a journey the validator accepts, with the
// discount on and off.
import { describe, expect, it } from 'vitest';
import {
  compileRecipe,
  defaultRecipeSettings,
  GraphSchema,
  parseRecipeSettings,
  RECIPE_EMAILS,
  RECIPE_KEYS,
  recipeEmails,
  recipeTimeline,
  validateJourney,
  type RecipeEmail,
  type RecipeKey,
  type TemplateFacts,
} from '../src/index.js';

const codeEmails: RecipeEmail[] = ['offer', 'expiring', 'welcome_code', 'come_back_code'];

function check(key: RecipeKey, discount: boolean) {
  const settings = parseRecipeSettings(
    key,
    'discount' in defaultRecipeSettings(key) ? { discount } : {},
  );
  const templates = Object.fromEntries(recipeEmails(key, settings).map((e) => [e, `tpl_${e}`]));
  const compiled = compileRecipe(key, settings, {
    templates,
    voucherId: 'dsc_1',
    topicId: 'stp_1',
    segmentId: 'seg_1',
  });
  GraphSchema.parse(compiled.graph);
  const facts = new Map<string, TemplateFacts>(
    recipeEmails(key, settings).map((email) => [
      `tpl_${email}`,
      {
        channel: 'email',
        kind: 'message',
        published: true,
        requiredObjects: [],
        couponKeys: [],
        showsLastCoupon: codeEmails.includes(email),
      },
    ]),
  );
  return validateJourney(
    { ...compiled, entry_filter: null, message_class: 'marketing', default_topic_id: null },
    {
      templates: facts,
      vouchers: new Map([['dsc_1', { usable: true }]]),
      verifiedSenders: new Set(),
      audiences: new Set(['seg_1']),
      emailConfigured: true,
      production: false,
    },
  );
}

describe('ready-made automations', () => {
  it.each(RECIPE_KEYS)('%s compiles to a valid journey with and without a discount', (key) => {
    for (const discount of [true, false]) {
      const result = check(key, discount);
      expect(result.errors).toEqual([]);
      expect(result.warnings.map((w) => w.code)).not.toContain('JRN_COUPON_EXPIRES_EARLY');
    }
  });

  it('uses every email a recipe declares', () => {
    for (const key of RECIPE_KEYS) {
      const used = new Set<string>();
      for (const discount of [true, false]) {
        const settings = parseRecipeSettings(
          key,
          'discount' in defaultRecipeSettings(key) ? { discount } : {},
        );
        for (const email of recipeEmails(key, settings)) used.add(email);
      }
      expect([...used].sort()).toEqual([...RECIPE_EMAILS[key]].sort());
    }
  });

  it('times the default abandoned cart at 15 minutes, 1 day and 5 days later', () => {
    const times = recipeTimeline('abandoned_cart', defaultRecipeSettings('abandoned_cart')).map(
      (m) => [m.email, m.after_minutes],
    );
    expect(times).toContainEqual(['reminder', 15]);
    expect(times).toContainEqual(['offer', 15 + 24 * 60]);
    expect(times).toContainEqual(['expiring', 15 + 6 * 24 * 60]);
  });
});
