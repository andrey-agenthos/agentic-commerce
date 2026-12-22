// F19 §8.15.0 (slice F19.21 part 1): the four ready-made automations of the campaigns MVP. A recipe
// is a settings form that compiles to an ordinary journey (trigger, exits, goal, graph) built only
// from the MVP triggers and steps. Pure data: the API compiles and saves it, the dashboard draws
// the same timeline from it.
import { z } from 'zod';
import type {
  ExitCondition,
  Goal,
  JourneyGraph,
  JourneyNode,
  TriggerConfig,
} from './definition.js';

export const RECIPE_KEYS = [
  'abandoned_cart',
  'welcome_series',
  'post_purchase_thank_you',
  'win_back',
] as const;
export type RecipeKey = (typeof RECIPE_KEYS)[number];

/** Which email of a recipe a template is; the seeded texts are looked up by it. */
export const RECIPE_EMAILS = {
  abandoned_cart: ['reminder', 'offer', 'expiring', 'still_there', 'last_call'],
  welcome_series: ['welcome', 'welcome_code', 'follow_up'],
  post_purchase_thank_you: ['thank_you'],
  win_back: ['miss_you', 'come_back_code', 'come_back'],
} as const satisfies Record<RecipeKey, readonly string[]>;
export type RecipeEmail = (typeof RECIPE_EMAILS)[RecipeKey][number];

const days = (fallback: number, max = 30) => z.number().int().min(1).max(max).default(fallback);
const discount = {
  /** A voucher with personal codes; null makes the setup create one of `discount_percent`. */
  voucher_id: z.string().min(1).max(64).nullable().default(null),
  discount_percent: z.number().int().min(1).max(90).default(10),
};

export const RECIPE_SETTINGS_SCHEMAS = {
  abandoned_cart: z
    .object({
      /** The wait before the first email: the channel's abandonment threshold (BR-F19-171). */
      first_wait_minutes: z.number().int().min(15).max(10_080).default(15),
      second_wait_days: days(1),
      third_wait_days: days(5),
      discount: z.boolean().default(true),
      ...discount,
      validity_days: days(7, 730),
      min_days_between_codes: days(90, 730),
    })
    .strict(),
  welcome_series: z
    .object({
      second_wait_days: days(3),
      discount: z.boolean().default(false),
      ...discount,
      validity_days: days(14, 730),
    })
    .strict(),
  post_purchase_thank_you: z.object({ wait_days: days(3) }).strict(),
  win_back: z
    .object({
      lapsed_days: days(90, 730),
      wait_days: days(7),
      discount: z.boolean().default(false),
      ...discount,
      validity_days: days(14, 730),
      /** Include customers who already qualify when it is turned on. */
      include_current: z.boolean().default(false),
    })
    .strict(),
} as const;

export type RecipeSettings = {
  [K in RecipeKey]: z.infer<(typeof RECIPE_SETTINGS_SCHEMAS)[K]>;
};
export type AnyRecipeSettings = RecipeSettings[RecipeKey];

export const parseRecipeSettings = <K extends RecipeKey>(key: K, value: unknown) =>
  RECIPE_SETTINGS_SCHEMAS[key].parse(value) as RecipeSettings[K];

export const defaultRecipeSettings = <K extends RecipeKey>(key: K) => parseRecipeSettings(key, {});

/** Whether these settings hand out a code. */
export const recipeGivesCode = (settings: AnyRecipeSettings): boolean =>
  'discount' in settings && settings.discount;

export type RecipeRefs = {
  /** The published template of each email used by the settings. */
  templates: Partial<Record<RecipeEmail, string>>;
  voucherId: string | null;
  topicId: string;
  /** The audience of *Win back*. */
  segmentId: string | null;
};

export type CompiledRecipe = {
  trigger_config: TriggerConfig;
  exit_conditions: ExitCondition[];
  goal: Goal | null;
  re_entry_policy: 'never' | 'after_cooldown' | 'always';
  re_entry_cooldown_seconds: number | null;
  concurrency_key: string | null;
  graph: JourneyGraph;
};

/** One step of what a customer receives, for the preview. `path` says who gets it. */
export type RecipeMoment = {
  email: RecipeEmail;
  /** Minutes after the start. */
  after_minutes: number;
  path: 'all' | 'code' | 'no_code';
  /** The email hands out or repeats the code. */
  shows_code: boolean;
};

const DAY = 24 * 60;

export function recipeTimeline<K extends RecipeKey>(
  key: K,
  settings: RecipeSettings[K],
): RecipeMoment[] {
  const moment = (
    email: RecipeEmail,
    after_minutes: number,
    path: RecipeMoment['path'] = 'all',
    shows_code = path === 'code',
  ): RecipeMoment => ({ email, after_minutes, path, shows_code });
  switch (key) {
    case 'abandoned_cart': {
      const s = settings as RecipeSettings['abandoned_cart'];
      const first = s.first_wait_minutes;
      const second = first + s.second_wait_days * DAY;
      const third = second + s.third_wait_days * DAY;
      return [
        moment('reminder', first),
        ...(s.discount
          ? [
              moment('offer', second, 'code'),
              moment('expiring', third, 'code'),
              moment('still_there', second, 'no_code'),
              moment('last_call', third, 'no_code'),
            ]
          : [moment('still_there', second), moment('last_call', third)]),
      ];
    }
    case 'welcome_series': {
      const s = settings as RecipeSettings['welcome_series'];
      return [
        ...(s.discount
          ? [moment('welcome_code', 0, 'code'), moment('welcome', 0, 'no_code')]
          : [moment('welcome', 0)]),
        moment('follow_up', s.second_wait_days * DAY),
      ];
    }
    case 'post_purchase_thank_you': {
      const s = settings as RecipeSettings['post_purchase_thank_you'];
      return [moment('thank_you', s.wait_days * DAY)];
    }
    case 'win_back': {
      const s = settings as RecipeSettings['win_back'];
      return [
        moment('miss_you', 0),
        ...(s.discount
          ? [
              moment('come_back_code', s.wait_days * DAY, 'code'),
              moment('come_back', s.wait_days * DAY, 'no_code'),
            ]
          : [moment('come_back', s.wait_days * DAY)]),
      ];
    }
  }
}

/** The emails the settings use, in the order they are sent. */
export const recipeEmails = <K extends RecipeKey>(key: K, settings: RecipeSettings[K]) =>
  recipeTimeline(key, settings).map((moment) => moment.email);

/** The key of the code step: `coupons.code` in a template that names it. */
export const RECIPE_CODE_STEP = 'code';

function graphBuilder(refs: RecipeRefs) {
  const nodes: JourneyNode[] = [{ id: 'start', type: 'trigger', config: {} }];
  const edges: JourneyGraph['edges'] = [];
  const link = (from: string, to: string, port = 'next') => {
    edges.push({ id: `${from}_${port}`, from, port, to });
  };
  return {
    link,
    email: (id: string, email: RecipeEmail) => {
      const template_id = refs.templates[email];
      if (!template_id) throw new Error(`The recipe has no template for ${email}`);
      nodes.push({ id, type: 'send_email', config: { template_id, topic_id: refs.topicId } });
    },
    wait: (id: string, amount: number) => {
      nodes.push({
        id,
        type: 'delay',
        config: { mode: 'duration', duration: { amount, unit: 'day' } },
      });
    },
    code: (validity_days: number, min_days_between_codes?: number) => {
      if (!refs.voucherId) throw new Error('The recipe has no voucher');
      nodes.push({
        id: RECIPE_CODE_STEP,
        key: RECIPE_CODE_STEP,
        type: 'issue_coupon',
        config: {
          voucher_id: refs.voucherId,
          validity_days,
          ...(min_days_between_codes ? { min_days_between_codes } : {}),
        },
      });
    },
    graph: (): JourneyGraph => ({ schema_version: 1, nodes, edges }),
  };
}

const on = (event: string, where: ExitCondition['where'] = []): TriggerConfig => ({
  type: 'event',
  event,
  where,
  channel_ids: [],
});
const exitOn = (event: string, where: ExitCondition['where'] = []): ExitCondition => ({
  type: 'event',
  event,
  where,
});
const result = (amount: number, exit: boolean): Goal => ({
  type: 'event',
  event: 'order.created',
  where: [],
  window: { amount, unit: 'day' },
  exit_on_conversion: exit,
  count_revenue: true,
});

const EMAIL_CHANNEL = { property: 'channel', operator: 'eq' as const, value: 'email' };

export function compileRecipe<K extends RecipeKey>(
  key: K,
  settings: RecipeSettings[K],
  refs: RecipeRefs,
): CompiledRecipe {
  const g = graphBuilder(refs);
  switch (key) {
    case 'abandoned_cart': {
      const s = settings as RecipeSettings['abandoned_cart'];
      g.email('m1', 'reminder');
      g.link('start', 'm1');
      g.wait('d1', s.second_wait_days);
      g.link('m1', 'd1');
      g.email('m2b', 'still_there');
      g.wait('d2b', s.third_wait_days);
      g.email('m3b', 'last_call');
      g.link('m2b', 'd2b');
      g.link('d2b', 'm3b');
      if (s.discount) {
        g.code(s.validity_days, s.min_days_between_codes);
        g.link('d1', RECIPE_CODE_STEP);
        g.email('m2', 'offer');
        g.wait('d2', s.third_wait_days);
        g.email('m3', 'expiring');
        g.link(RECIPE_CODE_STEP, 'm2');
        g.link(RECIPE_CODE_STEP, 'm2b', 'limited');
        g.link(RECIPE_CODE_STEP, 'm2b', 'failure');
        g.link('m2', 'd2');
        g.link('d2', 'm3');
      } else {
        g.link('d1', 'm2b');
      }
      return {
        trigger_config: on('checkout.abandoned'),
        exit_conditions: [exitOn('order.created')],
        goal: result(7, true),
        re_entry_policy: 'after_cooldown',
        re_entry_cooldown_seconds: 7 * 86_400,
        concurrency_key: null,
        graph: g.graph(),
      };
    }
    case 'welcome_series': {
      const s = settings as RecipeSettings['welcome_series'];
      g.email('m1', 'welcome');
      g.wait('d1', s.second_wait_days);
      g.email('m2', 'follow_up');
      if (s.discount) {
        g.code(s.validity_days);
        g.email('m1c', 'welcome_code');
        g.link('start', RECIPE_CODE_STEP);
        g.link(RECIPE_CODE_STEP, 'm1c');
        g.link(RECIPE_CODE_STEP, 'm1', 'failure');
        g.link('m1c', 'd1');
      } else {
        g.link('start', 'm1');
      }
      g.link('m1', 'd1');
      g.link('d1', 'm2');
      return {
        trigger_config: on('messaging.consent.changed', [
          EMAIL_CHANNEL,
          { property: 'new_status', operator: 'eq', value: 'subscribed' },
        ]),
        exit_conditions: [
          exitOn('messaging.consent.changed', [
            EMAIL_CHANNEL,
            { property: 'new_status', operator: 'eq', value: 'unsubscribed' },
          ]),
        ],
        goal: result(14, false),
        re_entry_policy: 'never',
        re_entry_cooldown_seconds: null,
        concurrency_key: null,
        graph: g.graph(),
      };
    }
    case 'post_purchase_thank_you': {
      const s = settings as RecipeSettings['post_purchase_thank_you'];
      g.wait('d1', s.wait_days);
      g.email('m1', 'thank_you');
      g.link('start', 'd1');
      g.link('d1', 'm1');
      return {
        trigger_config: on('order.fulfillment.delivered'),
        exit_conditions: [exitOn('order.cancelled'), exitOn('order.return.received')],
        goal: result(14, false),
        re_entry_policy: 'always',
        re_entry_cooldown_seconds: null,
        // "Once per order": a second parcel of the same order does not start a second run.
        concurrency_key: 'event.order.id',
        graph: g.graph(),
      };
    }
    case 'win_back': {
      const s = settings as RecipeSettings['win_back'];
      if (!refs.segmentId) throw new Error('The recipe has no audience');
      g.email('m1', 'miss_you');
      g.wait('d1', s.wait_days);
      g.email('m2b', 'come_back');
      g.link('start', 'm1');
      g.link('m1', 'd1');
      if (s.discount) {
        g.code(s.validity_days);
        g.email('m2', 'come_back_code');
        g.link('d1', RECIPE_CODE_STEP);
        g.link(RECIPE_CODE_STEP, 'm2');
        g.link(RECIPE_CODE_STEP, 'm2b', 'failure');
      } else {
        g.link('d1', 'm2b');
      }
      return {
        trigger_config: {
          type: 'segment_entered',
          segment_id: refs.segmentId,
          include_current_members: s.include_current,
        },
        exit_conditions: [exitOn('order.created')],
        goal: result(14, true),
        re_entry_policy: 'after_cooldown',
        re_entry_cooldown_seconds: 180 * 86_400,
        concurrency_key: null,
        graph: g.graph(),
      };
    }
  }
}
