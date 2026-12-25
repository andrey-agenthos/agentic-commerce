import type { Review, ReviewSettings } from '@commerce/contracts';
import type { MessageDescriptor, MessageParams, Translate } from '../../../shared/i18n';
import { reviewsMessages as m } from './messages';

export type Explanation = { message: MessageDescriptor; params?: MessageParams };
type Condition = ReviewSettings['auto_publish_rules']['publish_if']['conditions'][number];

const record = (value: unknown): Record<string, unknown> | null =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];

function signalLabel(t: Translate, signal: string): string {
  const message = (m.explain.signal as Record<string, MessageDescriptor | undefined>)[signal];
  return message ? t(message) : signal;
}

function fieldLabel(t: Translate, field: string): string {
  const message = (m.ruleField as Record<string, MessageDescriptor | undefined>)[field];
  return message ? t(message) : field;
}

function opLabel(t: Translate, op: string): string {
  const message = (m.ruleOp as Record<string, MessageDescriptor | undefined>)[op];
  return message ? t(message) : op;
}

/** §8.13 step 4: what the moderation app answered, or why the review is held without an answer. */
function externalLine(t: Translate, external: Record<string, unknown>): Explanation {
  if (external['error'] === 'no_app') return { message: m.explain.externalNoApp };
  if (typeof external['error'] === 'string') return { message: m.explain.externalFailed };
  const code = String(external['verdict']);
  const label = (m.explain.verdict as Record<string, MessageDescriptor | undefined>)[code];
  const verdict = label ? t(label) : code;
  return typeof external['reason'] === 'string'
    ? { message: m.explain.externalReason, params: { verdict, reason: external['reason'] } }
    : { message: m.explain.external, params: { verdict } };
}

const valueText = (value: unknown): string =>
  Array.isArray(value) ? value.map(String).join(', ') : String(value);

/**
 * §12.6 "auto-moderation explanation": why the pipeline of §8.13 held (or rejected) a review, from
 * `auto_moderation` = `{ profanity: { matched }, spam_score, signals, external, decision,
 * rules_evaluated: [{ field, op, value, actual, passed }], author_flagged }`. Reviews moderated
 * before F14.13 have no `value`/`actual`: the value then comes from the current settings' condition
 * with the same field and comparison, and the rating from the review.
 */
export function explainModeration(
  review: Pick<Review, 'auto_moderation' | 'rating'>,
  conditions: readonly Condition[],
  t: Translate,
): Explanation[] {
  const auto = review.auto_moderation;
  const lines: Explanation[] = [];
  const matched = strings(record(auto['profanity'])?.['matched']);
  if (matched.length > 0)
    lines.push({ message: m.explain.profanity, params: { words: matched.join(', ') } });

  const score = typeof auto['spam_score'] === 'number' ? auto['spam_score'] : null;
  const signals = strings(auto['signals']);
  if (score !== null && (score > 0 || signals.length > 0)) {
    lines.push(
      signals.length > 0
        ? {
            message: m.explain.spamSignals,
            params: {
              score: score.toFixed(2),
              signals: signals.map((signal) => signalLabel(t, signal)).join(', '),
            },
          }
        : { message: m.explain.spam, params: { score: score.toFixed(2) } },
    );
  }

  const evaluated = Array.isArray(auto['rules_evaluated']) ? auto['rules_evaluated'] : [];
  for (const entry of evaluated) {
    const rule = record(entry);
    if (rule === null || rule['passed'] !== false) continue;
    const field = String(rule['field']);
    const op = String(rule['op']);
    const stored = 'value' in rule;
    const condition = stored
      ? { value: rule['value'] }
      : conditions.find((item) => item.field === field && item.op === op);
    if (field === 'rating' && condition !== undefined) {
      const actual = 'actual' in rule ? valueText(rule['actual']) : review.rating;
      lines.push({
        message: m.explain.failedRating,
        params: { actual, op: opLabel(t, op), value: valueText(condition.value) },
      });
      continue;
    }
    const expected = condition === undefined ? '' : ` ${valueText(condition.value)}`;
    lines.push({
      message: m.explain.failed,
      params: { field: fieldLabel(t, field), op: `${opLabel(t, op)}${expected}` },
    });
  }

  if (auto['author_flagged'] === true) lines.push({ message: m.explain.authorFlagged });

  const external = record(auto['external']);
  if (external !== null && typeof external['verdict'] === 'string') {
    lines.push(externalLine(t, external));
  }
  return lines;
}
