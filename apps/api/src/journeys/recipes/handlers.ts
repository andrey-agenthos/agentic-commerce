// F19 §9.5 ready-made automations (slice F19.21 part 1): compiles a setup into an ordinary journey
// through the journey's own handlers. The emails, the discount and the audience it needs are made
// through their operations; nothing of another module is written directly.
import {
  ApiError,
  channelCheckoutSettingsUpdate,
  channelList,
  compileRecipe,
  journeyError,
  parseRecipeSettings,
  RECIPE_KEYS,
  recipeEmails,
  recipeGivesCode,
  segmentCreate,
  segmentList,
  segmentUpdate,
  subscriptionTopicList,
  templateCreate,
  templatePublish,
  voucherCreate,
  voucherGet,
  type journeyCreateFromRecipe,
  type journeyRecipeSettingsUpdate,
  type AnyRecipeSettings,
  type Operation,
  type RecipeEmail,
  type RecipeKey,
  type RecipeSettings,
} from '@commerce/contracts';
import { and, db, eq, inArray, isNull, schema, sql } from '@commerce/db';
import type { z } from 'zod';
import { environmentLocales } from '../../automations/template.handlers.js';
import type { OperationContext, OperationHandlers } from '../../gateway/handlers.js';
import { invoke } from '../../gateway/invoke.js';
import { findJourney, type definitionHandlers } from '../definition.handlers.js';
import { presentJourney, type JourneyRow } from '../present.js';
import { seedContent, seedLanguage } from './emails.js';

/** What `journey.recipe_settings` holds. */
export type StoredRecipe = {
  values: AnyRecipeSettings;
  templates: Partial<Record<RecipeEmail, string>>;
  /** The discount the setup created, and its percentage, so a later save can reuse it. */
  voucher?: { id: string; percent: number };
  segment_id?: string;
  detached?: boolean;
};

export const storedRecipe = (row: JourneyRow): StoredRecipe | null =>
  row.recipe_key ? (row.recipe_settings as unknown as StoredRecipe) : null;

/** The recipe journeys that still count: a stopped or archived one can be set up again. */
const SET_UP = ['draft', 'active', 'paused'];

const CODE_PREFIXES: Record<RecipeKey, string> = {
  abandoned_cart: 'CART-',
  welcome_series: 'HELLO-',
  post_purchase_thank_you: 'THANKS-',
  win_back: 'BACK-',
};

type In<O extends Operation> = z.output<O['input']>;

function settingsOf<K extends RecipeKey>(key: K, value: unknown): RecipeSettings[K] {
  try {
    return parseRecipeSettings(key, value);
  } catch (error) {
    const path = (error as { issues?: { path: (string | number)[] }[] }).issues?.[0]?.path;
    throw journeyError('RECIPE_SETTINGS_INVALID', path?.join('.'));
  }
}

function assertMay(context: OperationContext, ...permissions: string[]): void {
  const missing = permissions.filter((p) => !context.principal.permissions.has(p));
  if (missing.length > 0) {
    throw new ApiError({ code: 'PERMISSION_DENIED', details: { required: missing } });
  }
}

export function recipeHandlers(deps: {
  handlers: OperationHandlers;
  journeys: Pick<ReturnType<typeof definitionHandlers>, 'create' | 'draftSave' | 'update'>;
}) {
  const call = <O extends Operation>(
    operation: O,
    input: z.input<O['input']>,
    context: OperationContext,
  ) => invoke(deps.handlers, operation, input, context);

  async function channels(context: OperationContext) {
    return (await call(channelList, { first: 100 }, context)).items;
  }

  async function voucherFor(
    context: OperationContext,
    key: RecipeKey,
    name: string,
    settings: AnyRecipeSettings,
    stored: StoredRecipe | null,
  ): Promise<{ id: string | null; own?: StoredRecipe['voucher'] }> {
    if (!recipeGivesCode(settings) || !('voucher_id' in settings)) return { id: null };
    if (settings.voucher_id) {
      assertMay(context, 'discounts:read');
      const voucher = await call(voucherGet, { id: settings.voucher_id }, context);
      if (voucher.status !== 'active' || voucher.personal_code_settings === null) {
        throw journeyError('RECIPE_SETTINGS_INVALID', 'voucher_id');
      }
      return { id: voucher.id, own: stored?.voucher };
    }
    const percent = settings.discount_percent;
    // The same percentage keeps the discount made before, unless it was changed since.
    if (stored?.voucher?.percent === percent) {
      const voucher = await call(voucherGet, { id: stored.voucher.id }, context);
      if (voucher.status === 'active') return { id: voucher.id, own: stored.voucher };
    }
    assertMay(context, 'discounts:write', 'discounts:publish');
    const listings = (await channels(context)).map((channel) => ({ channel_id: channel.id }));
    if (listings.length === 0) {
      throw journeyError('RECIPE_REQUIREMENT_MISSING', undefined, { missing: ['channel'] });
    }
    const voucher = await call(
      voucherCreate,
      {
        name: `${name} ${String(percent)} %`,
        type: 'entire_order',
        source: 'automation',
        reward_value_type: 'percentage',
        reward_value: String(percent),
        channel_listings: listings,
        personal_code_settings: {
          prefix: CODE_PREFIXES[key],
          length: 10,
          max_codes_per_customer: 100,
          reuse_existing: false,
        },
        activate: true,
      },
      context,
    );
    return { id: voucher.id, own: { id: voucher.id, percent } };
  }

  async function audienceFor(
    context: OperationContext,
    name: string,
    settings: RecipeSettings['win_back'],
    stored: StoredRecipe | null,
  ): Promise<string> {
    assertMay(context, 'segments:write');
    // The phrase "ordered before, but not in the last N days" (§8.20.3).
    const definition = {
      version: 1 as const,
      root: {
        type: 'group' as const,
        op: 'and' as const,
        conditions: [
          {
            type: 'order_aggregate' as const,
            metric: 'orders_count' as const,
            operator: 'gte' as const,
            value: 1,
          },
          {
            type: 'order_aggregate' as const,
            metric: 'days_since_last_order' as const,
            operator: 'gte' as const,
            value: settings.lapsed_days,
          },
        ],
      },
    };
    if (stored?.segment_id) {
      const before = (stored.values as RecipeSettings['win_back']).lapsed_days;
      if (before !== settings.lapsed_days) {
        const input = segmentUpdate.input.parse({ id: stored.segment_id, definition });
        await call(segmentUpdate, input, context);
      }
      return stored.segment_id;
    }
    // A set-up archived earlier may have left its audience behind: audience names are unique.
    assertMay(context, 'segments:read');
    const taken = new Set<string>();
    let after: string | undefined;
    do {
      const page = await call(segmentList, { first: 100, ...(after ? { after } : {}) }, context);
      for (const segment of page.items) taken.add(segment.name.toLowerCase());
      after = page.page_info.has_next_page ? (page.page_info.end_cursor ?? undefined) : undefined;
    } while (after);
    let free = name;
    for (let n = 2; taken.has(free.toLowerCase()); n += 1) free = `${name} ${String(n)}`;
    return (await call(segmentCreate, { name: free, definition }, context)).id;
  }

  /** A published visual email per use of the recipe, seeded in the environment's languages. */
  async function templatesFor(
    context: OperationContext,
    key: RecipeKey,
    name: string,
    settings: AnyRecipeSettings,
    stored: StoredRecipe | null,
  ): Promise<Partial<Record<RecipeEmail, string>>> {
    const templates: Partial<Record<RecipeEmail, string>> = { ...stored?.templates };
    const wanted = [...new Set(recipeEmails(key, settings as never))];
    const { locales, fallback } = await environmentLocales();
    const languages = locales.size > 0 ? [...locales] : [fallback];
    for (const email of wanted) {
      if (templates[email]) continue;
      const base = `rcp-${key}-${email}`;
      const taken = await db
        .select({ key: schema.messageTemplate.key })
        .from(schema.messageTemplate)
        .where(sql`${schema.messageTemplate.key} like ${`${base}%`}`);
      const used = new Set(taken.map((row) => row.key));
      let templateKey = base;
      for (let n = 2; used.has(templateKey); n += 1) templateKey = `${base}-${String(n)}`;
      const created = await call(
        templateCreate,
        {
          key: templateKey,
          channel: 'email',
          editor: 'visual',
          category: 'marketing',
          name: `${name} – ${String(wanted.indexOf(email) + 1)}`.slice(0, 120),
          default_locale: fallback,
          contents: Object.fromEntries(
            languages.map((locale) => [locale, seedContent(email, seedLanguage(locale))]),
          ),
        },
        context,
      );
      await call(templatePublish, { id: created.id }, context);
      templates[email] = created.id;
    }
    return templates;
  }

  /** Writes the compiled draft and remembers the answers of the form. */
  async function save(
    context: OperationContext,
    journey: JourneyRow,
    key: RecipeKey,
    name: string,
    settings: AnyRecipeSettings,
    stored: StoredRecipe | null,
  ) {
    const topics = await call(subscriptionTopicList, { first: 100 }, context);
    const topic = topics.items.find((item) => item.key === 'promotions');
    if (!topic) {
      throw journeyError('RECIPE_REQUIREMENT_MISSING', undefined, { missing: ['topic'] });
    }
    const voucher = await voucherFor(context, key, name, settings, stored);
    const segmentId =
      key === 'win_back'
        ? await audienceFor(context, name, settings as RecipeSettings['win_back'], stored)
        : null;
    const templates = await templatesFor(context, key, name, settings, stored);
    const compiled = compileRecipe(key, settings as never, {
      templates,
      voucherId: voucher.id,
      topicId: topic.id,
      segmentId,
    });
    await deps.journeys.draftSave({ id: presentJourney(journey, null).id, ...compiled }, context);
    const next: StoredRecipe = {
      values: settings,
      templates,
      ...(voucher.own ? { voucher: voucher.own } : {}),
      ...(segmentId ? { segment_id: segmentId } : {}),
    };
    const [row] = await db
      .update(schema.journey)
      .set({
        recipe_key: key,
        recipe_version: 1,
        recipe_settings: next,
      })
      .where(eq(schema.journey.id, journey.id))
      .returning();
    if (!row) throw new Error('The journey row vanished.');
    const [active] = row.active_version_id
      ? await db
          .select({ n: schema.journeyVersion.version_number })
          .from(schema.journeyVersion)
          .where(eq(schema.journeyVersion.id, row.active_version_id))
      : [];
    return presentJourney(row, active?.n ?? null);
  }

  return {
    list: async (_input: unknown, context: OperationContext) => {
      const environment = context.environment;
      const rows = environment
        ? await db
            .select()
            .from(schema.journey)
            .where(
              and(
                eq(schema.journey.environment_id, environment.id),
                inArray(schema.journey.status, SET_UP),
                isNull(schema.journey.archived_at),
              ),
            )
        : [];
      const items = RECIPE_KEYS.map((key) => {
        const row = rows.find((candidate) => candidate.recipe_key === key);
        const stored = row ? storedRecipe(row) : null;
        return {
          key,
          journey: row ? presentJourney(row, null) : null,
          settings: stored?.values ?? null,
          templates: stored?.templates ?? {},
        };
      });
      return { items };
    },

    create: async (input: In<typeof journeyCreateFromRecipe>, context: OperationContext) => {
      const key = input.recipe_key;
      const settings = settingsOf(key, input.settings);
      // Two clicks at once must not set the recipe up twice.
      await db.execute(sql`select pg_advisory_xact_lock(hashtext(${`recipe:${key}`}))`);
      const existing = await db
        .select({ id: schema.journey.id })
        .from(schema.journey)
        .where(and(eq(schema.journey.recipe_key, key), inArray(schema.journey.status, SET_UP)))
        .limit(1);
      if (existing.length > 0) throw journeyError('RECIPE_SINGLE_INSTANCE');
      const created = await deps.journeys.create(
        {
          name: input.name,
          trigger_config: { type: 'event', event: 'order.created', where: [], channel_ids: [] },
          exit_on_order: false,
        },
        context,
      );
      const journey = await findJourney(created.id, true);
      return save(context, journey, key, input.name, settings, null);
    },

    settingsUpdate: async (
      input: In<typeof journeyRecipeSettingsUpdate>,
      context: OperationContext,
    ) => {
      const journey = await findJourney(input.id, true);
      const stored = storedRecipe(journey);
      if (!journey.recipe_key || !stored || stored.detached) {
        throw journeyError('JOURNEY_RECIPE_LOCKED');
      }
      if (journey.status === 'stopped' || journey.status === 'archived') {
        throw journeyError('JOURNEY_NOT_EDITABLE');
      }
      const key = journey.recipe_key as RecipeKey;
      const settings = settingsOf(key, input.settings);
      return save(context, journey, key, journey.name, settings, stored);
    },

    /** A change of the steps by hand ends the simple setup (BR-F19-67). */
    detach: async (ref: string) => {
      const journey = await findJourney(ref);
      const stored = storedRecipe(journey);
      if (!stored || stored.detached) return;
      await db
        .update(schema.journey)
        .set({ recipe_settings: { ...stored, detached: true } })
        .where(eq(schema.journey.id, journey.id));
    },

    /**
     * Turning *Abandoned cart* on makes the wait before its first email the abandonment threshold
     * of every channel (BR-F19-171). Without the permission the current values stay.
     */
    turnedOn: async (journey: JourneyRow, context: OperationContext) => {
      const stored = storedRecipe(journey);
      if (journey.recipe_key !== 'abandoned_cart' || !stored || stored.detached) return;
      const { permissions } = context.principal;
      if (!permissions.has('checkouts:configure') || !permissions.has('channels:read')) return;
      const minutes = (stored.values as RecipeSettings['abandoned_cart']).first_wait_minutes;
      for (const channel of await channels(context)) {
        await call(
          channelCheckoutSettingsUpdate,
          {
            channel_id: channel.id,
            abandonment_enabled: true,
            abandonment_threshold_minutes: minutes,
          },
          context,
        );
      }
    },
  };
}
