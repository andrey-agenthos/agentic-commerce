import {
  AutoPublishRulesSchema,
  ReviewSettingsSchema,
  type ReviewSettings,
} from '@commerce/contracts';
import { z } from 'zod';
import { reviewsMessages as m } from './messages';

const ConditionSchema = AutoPublishRulesSchema.shape.publish_if.shape.conditions.element;
export const RULE_FIELDS = ConditionSchema.shape.field.options;
export const RULE_OPS = ConditionSchema.shape.op.options;
export type RuleField = (typeof RULE_FIELDS)[number];
export type RuleOp = (typeof RULE_OPS)[number];

/** §8.13 facts by type: the value input of a condition follows its field. */
export const BOOLEAN_FIELDS: readonly RuleField[] = [
  'is_verified_purchase',
  'profanity_matched',
  'has_media',
  'is_guest',
  'contains_url',
];
export const NUMBER_FIELDS: readonly RuleField[] = [
  'rating',
  'spam_score',
  'body_length',
  'author_review_count_published',
];
export const LIST_OPS: readonly RuleOp[] = ['in', 'not_in'];

const lines = (text: string) => [
  ...new Set(
    text
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line !== ''),
  ),
];

/**
 * The settings form (§12.10): the contract schema, with the word lists as one-per-line text and
 * the rule values as text until submit.
 */
const PlainFieldsSchema = ReviewSettingsSchema.omit({
  updated_at: true,
  version: true,
  profanity_custom_words: true,
  profanity_allow_words: true,
  auto_publish_rules: true,
});

export const reviewSettingsFormSchema = PlainFieldsSchema.extend({
  custom_words: z.string(),
  allow_words: z.string(),
  rules_match: z.enum(['all', 'any']),
  always_hold_if_author_flagged: z.boolean(),
  conditions: z
    .array(
      z.object({
        field: ConditionSchema.shape.field,
        op: ConditionSchema.shape.op,
        value: z.string(),
      }),
    )
    .max(20),
}).superRefine((values, context) => {
  for (const name of ['custom_words', 'allow_words'] as const) {
    if (lines(values[name]).some((word) => word.length > 64)) {
      context.addIssue({ code: 'custom', path: [name], message: m.settings.wordTooLong.key });
    }
  }
  values.conditions.forEach((condition, index) => {
    if (!NUMBER_FIELDS.includes(condition.field)) return;
    const parts = LIST_OPS.includes(condition.op) ? condition.value.split(',') : [condition.value];
    if (parts.some((part) => part.trim() === '' || !Number.isFinite(Number(part)))) {
      context.addIssue({
        code: 'custom',
        path: ['conditions', index, 'value'],
        message: m.settings.rules.invalidNumber.key,
      });
    }
  });
});

export type ReviewSettingsFormValues = z.infer<typeof reviewSettingsFormSchema>;

const scalarText = (value: unknown): string =>
  typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean'
    ? String(value)
    : value === undefined || value === null
      ? ''
      : JSON.stringify(value);
const textOf = (value: unknown): string =>
  Array.isArray(value) ? value.map(scalarText).join(', ') : scalarText(value);

export function toFormValues(settings: ReviewSettings): ReviewSettingsFormValues {
  const { profanity_custom_words, profanity_allow_words, auto_publish_rules } = settings;
  return {
    // `parse` drops the fields the form edits differently (and updated_at, version).
    ...PlainFieldsSchema.parse(settings),
    custom_words: profanity_custom_words.join('\n'),
    allow_words: profanity_allow_words.join('\n'),
    rules_match: auto_publish_rules.publish_if.match,
    always_hold_if_author_flagged: auto_publish_rules.always_hold_if_author_flagged ?? false,
    conditions: auto_publish_rules.publish_if.conditions.map((condition) => ({
      field: condition.field,
      op: condition.op,
      value: textOf(condition.value),
    })),
  };
}

function conditionValue(field: RuleField, op: RuleOp, text: string): unknown {
  const one = (part: string): unknown => {
    const value = part.trim();
    if (BOOLEAN_FIELDS.includes(field)) return value === 'true';
    if (NUMBER_FIELDS.includes(field)) return Number(value);
    return value;
  };
  return LIST_OPS.includes(op)
    ? text
        .split(',')
        .filter((part) => part.trim() !== '')
        .map(one)
    : one(text);
}

type SettingsPatch = Partial<Omit<ReviewSettings, 'updated_at' | 'version'>>;

/** The `review_settings.update` input: only the fields that differ from `settings`. */
export function toPatch(values: ReviewSettingsFormValues, settings: ReviewSettings): SettingsPatch {
  const {
    custom_words,
    allow_words,
    rules_match,
    always_hold_if_author_flagged,
    conditions,
    ...rest
  } = values;
  const next: SettingsPatch = {
    ...rest,
    profanity_custom_words: lines(custom_words),
    profanity_allow_words: lines(allow_words),
    auto_publish_rules: {
      ...settings.auto_publish_rules,
      publish_if: {
        match: rules_match,
        conditions: conditions.map((condition) => ({
          field: condition.field,
          op: condition.op,
          value: conditionValue(condition.field, condition.op, condition.value),
        })),
      },
      always_hold_if_author_flagged,
    },
  };
  return Object.fromEntries(
    Object.entries(next).filter(
      ([key, value]) =>
        JSON.stringify(value) !== JSON.stringify(settings[key as keyof ReviewSettings]),
    ),
  );
}

export const wordCount = (text: string) => lines(text).length;
