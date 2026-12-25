import { createHash } from 'node:crypto';
import { builtinProfanity, fold, wordVariants } from './review-profanity.js';

// F14 §8.13 moderation on submit: normalization, the profanity match against the built-in
// dictionary of the review's locale and the merchant's word lists (leetspeak read as letters,
// F14.13), the spam score, the "hold a flagged author" rule and the publish decision.
// The external `review.moderate` verdict comes in as input (`ReviewModerationApps`).

export type ReviewStatus = 'pending' | 'published' | 'rejected';
export type ModerationReason =
  'profanity' | 'spam' | 'external_moderation' | 'low_rating_review' | 'unverified' | 'other';

export type ModerationSettings = {
  auto_publish_mode: 'never' | 'always' | 'rules';
  auto_publish_rules: unknown;
  profanity_filter_enabled: boolean;
  profanity_custom_words: readonly string[];
  profanity_allow_words: readonly string[];
  profanity_action: 'hold' | 'reject' | 'mask';
  spam_filter_enabled: boolean;
  spam_hold_threshold: number;
  spam_reject_threshold: number;
};

export type ReviewFacts = {
  is_verified_purchase: boolean;
  rating: number;
  profanity_matched: boolean;
  spam_score: number;
  has_media: boolean;
  body_length: number;
  author_review_count_published: number;
  is_guest: boolean;
  locale: string;
  source: string;
  contains_url: boolean;
};

/** §8.13 step 4: the strictest answer of the moderation apps, stored in `auto_moderation.external`. */
export type ExternalVerdict = {
  verdict: 'publish' | 'hold' | 'reject';
  reason: string | null;
  scores: Record<string, number>;
  /** Why the review is held without an app's verdict: `no_app` or the failure of the call. */
  error: string | null;
};

export type ModerationInput = {
  title: string | null;
  body: string | null;
  rating: number;
  locale: string;
  source: string;
  isVerified: boolean;
  isGuest: boolean;
  hasMedia: boolean;
  authorPublishedCount: number;
  /** The verdict of the moderation apps; absent when they were not asked. */
  external?: ExternalVerdict | null;
  /** Another review of the environment with the same content hash in the last 30 days. */
  duplicate: boolean;
  /** Other reviews submitted from the same IP in the last 10 minutes (F14.13). */
  recentFromIp?: number;
  /** Minutes since the author's account was created; null for a guest (F14.13). */
  authorAgeMinutes?: number | null;
  /** An earlier review of the author was rejected as spam, fake or profanity (F14.13). */
  authorFlagged?: boolean;
};

export type ModerationResult = {
  status: ReviewStatus;
  reason: ModerationReason | null;
  title: string | null;
  body: string | null;
  /** The text before masking, kept for staff (`private_metadata._original`). */
  original: { title: string | null; body: string | null } | null;
  autoModeration: Record<string, unknown>;
};

// eslint-disable-next-line no-control-regex -- stripping control characters is the point
const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;
const URL_PATTERN = /\b(?:https?:\/\/|www\.)\S+/gi;
const EMAIL_PATTERN = /[\w.+-]+@[\w-]+\.[\w.-]+/;
const PHONE_PATTERN = /(?:\+|00)?\d[\d\s/().-]{7,}\d/;

/** §8.13 step 1: NFC, no control characters, at most three newlines in a row. */
export function normalizeText(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  const text = value
    .normalize('NFC')
    .replace(/\r\n?/g, '\n')
    .replace(CONTROL, '')
    .replace(/\n{4,}/g, '\n\n\n')
    .trim();
  return text === '' ? null : text;
}

/** sha256 of the lower-cased body with whitespace collapsed (duplicate detection). */
export function contentHash(body: string | null): string {
  const normalized = (body ?? '').toLowerCase().replace(/\s+/g, ' ').trim();
  return createHash('sha256').update(normalized).digest('hex');
}

/**
 * §8.13 step 2: the blocked words found in title and body. The dictionary is the built-in one of
 * the locale plus the merchant's custom words minus the allow-list; a word matches as written or
 * as one of its leetspeak variants.
 */
export function profanityMatches(
  text: string,
  settings: ModerationSettings,
  locale = 'en',
): string[] {
  if (!settings.profanity_filter_enabled) return [];
  const allowed = new Set(settings.profanity_allow_words.map(fold));
  const blocked = new Set(
    [...builtinProfanity(locale), ...settings.profanity_custom_words]
      .map(fold)
      .filter((word) => word !== '' && !allowed.has(word)),
  );
  return [...wordVariants(text)].filter((word) => blocked.has(word));
}

function mask(text: string | null, matched: readonly string[]): string | null {
  if (text === null || matched.length === 0) return text;
  const blocked = new Set(matched);
  // A token is masked when it or one of its leetspeak variants is blocked (`sh1t` → `****`).
  return text.replace(/\S+/gu, (token) =>
    [...wordVariants(token)].some((variant) => blocked.has(variant))
      ? token.replace(
          /^([("'«„“]*)(.*?)([.,;:!?)"'»”]*)$/u,
          (_all, open: string, word: string, close: string) =>
            `${open}${word.replace(/\S/gu, '*')}${close}`,
        )
      : token,
  );
}

/** §8.13 step 3: 1 − Π(1 − s_i) over the signals the review itself carries. */
export function spamSignals(input: ModerationInput): { score: number; signals: string[] } {
  const body = input.body ?? '';
  const text = `${input.title ?? ''} ${body}`;
  const parts: [string, number][] = [];
  const urls = text.match(URL_PATTERN)?.length ?? 0;
  if (urls >= 3) parts.push(['urls', 0.7]);
  else if (urls >= 1) parts.push(['url', 0.3]);
  if (EMAIL_PATTERN.test(body) || PHONE_PATTERN.test(body)) parts.push(['personal_info', 0.4]);
  if (input.duplicate && body.length >= 20) parts.push(['duplicate', 0.8]);
  const letters = body.replace(/[^\p{L}]/gu, '');
  if (body.length > 20 && letters.length > 0) {
    const upper = letters.replace(/[^\p{Lu}]/gu, '').length;
    if (upper / letters.length > 0.7) parts.push(['all_caps', 0.2]);
  }
  if (/(.)\1{7,}/u.test(body)) parts.push(['repeated_chars', 0.2]);
  if (body.length < 3 && (input.rating === 1 || input.rating === 5) && !input.isVerified) {
    parts.push(['empty_extreme', 0.1]);
  }
  // "≥ 3 submissions from the same IP in 10 min": this one and two others.
  if ((input.recentFromIp ?? 0) >= 2) parts.push(['ip_rate', 0.5]);
  const age = input.authorAgeMinutes ?? null;
  if (age !== null && age < 10 && !input.isVerified) parts.push(['new_account', 0.2]);
  const score = 1 - parts.reduce((product, [, s]) => product * (1 - s), 1);
  return { score: Math.round(score * 1000) / 1000, signals: parts.map(([name]) => name) };
}

type Condition = { field: keyof ReviewFacts; op: string; value: unknown };
type Rules = {
  publish_if: { match: 'all' | 'any'; conditions: Condition[] };
  always_hold_if_author_flagged?: boolean;
};

function holds(condition: Condition, facts: ReviewFacts): boolean {
  const actual = facts[condition.field];
  const expected = condition.value;
  switch (condition.op) {
    case 'eq':
      return actual === expected;
    case 'neq':
      return actual !== expected;
    case 'gt':
      return typeof actual === 'number' && typeof expected === 'number' && actual > expected;
    case 'gte':
      return typeof actual === 'number' && typeof expected === 'number' && actual >= expected;
    case 'lt':
      return typeof actual === 'number' && typeof expected === 'number' && actual < expected;
    case 'lte':
      return typeof actual === 'number' && typeof expected === 'number' && actual <= expected;
    case 'in':
      return Array.isArray(expected) && expected.includes(actual);
    case 'not_in':
      return Array.isArray(expected) && !expected.includes(actual);
    default:
      return false;
  }
}

/** The pending reason of the first failing condition (§8.13 step 5, last line). */
function reasonOf(condition: Condition): ModerationReason {
  if (condition.field === 'is_verified_purchase') return 'unverified';
  if (condition.field === 'rating') return 'low_rating_review';
  return 'other';
}

/** The whole pipeline of §8.13 for one review. */
/** What the publish decision reads: the review's facts and what the filters found in it. */
export type DecisionInput = {
  matched: readonly string[];
  spam: { score: number; signals: readonly string[] };
  facts: Omit<ReviewFacts, 'profanity_matched' | 'spam_score' | 'contains_url'>;
  authorFlagged: boolean;
  external?: ExternalVerdict['verdict'] | null;
};

export type Decision = {
  status: ReviewStatus;
  reason: ModerationReason | null;
  evaluated: { field: string; op: string; value: unknown; actual: unknown; passed: boolean }[];
};

/**
 * §8.13 steps 3–5: the status of a review from its facts and the settings. `moderate` runs it on
 * submit; the auto-publish dry-run runs it again over recent reviews with proposed settings.
 */
export function decide(input: DecisionInput, settings: ModerationSettings): Decision {
  const { matched, spam } = input;
  const facts: ReviewFacts = {
    ...input.facts,
    profanity_matched: matched.length > 0,
    spam_score: spam.score,
    contains_url: spam.signals.includes('url') || spam.signals.includes('urls'),
  };
  const rules = settings.auto_publish_rules as Rules | null;
  const evaluated: Decision['evaluated'] = [];

  let status: ReviewStatus;
  let reason: ModerationReason | null = null;
  const has = matched.length > 0;
  if (settings.spam_filter_enabled && spam.score >= settings.spam_reject_threshold) {
    [status, reason] = ['rejected', 'spam'];
  } else if (has && settings.profanity_action === 'reject') {
    [status, reason] = ['rejected', 'profanity'];
  } else if (input.external === 'reject') {
    [status, reason] = ['rejected', 'external_moderation'];
  } else if (settings.auto_publish_mode === 'never') {
    status = 'pending';
  } else if (has && settings.profanity_action === 'hold') {
    [status, reason] = ['pending', 'profanity'];
  } else if (settings.spam_filter_enabled && spam.score >= settings.spam_hold_threshold) {
    [status, reason] = ['pending', 'spam'];
  } else if (input.external === 'hold') {
    [status, reason] = ['pending', 'external_moderation'];
  } else if (rules?.always_hold_if_author_flagged === true && input.authorFlagged) {
    [status, reason] = ['pending', 'other'];
  } else if (settings.auto_publish_mode === 'always') {
    status = 'published';
  } else {
    const conditions = rules?.publish_if.conditions ?? [];
    let firstFailing: Condition | undefined;
    for (const condition of conditions) {
      const passed = holds(condition, facts);
      evaluated.push({
        field: condition.field,
        op: condition.op,
        value: condition.value,
        actual: facts[condition.field],
        passed,
      });
      if (!passed) firstFailing ??= condition;
    }
    const publish =
      (rules?.publish_if.match ?? 'all') === 'all'
        ? firstFailing === undefined
        : conditions.length === 0 || evaluated.some((entry) => entry.passed);
    if (publish) status = 'published';
    else [status, reason] = ['pending', firstFailing ? reasonOf(firstFailing) : 'other'];
  }
  return { status, reason, evaluated };
}

export function moderate(input: ModerationInput, settings: ModerationSettings): ModerationResult {
  const matched = profanityMatches(
    `${input.title ?? ''} ${input.body ?? ''}`,
    settings,
    input.locale,
  );
  const spam = settings.spam_filter_enabled ? spamSignals(input) : { score: 0, signals: [] };
  const { status, reason, evaluated } = decide(
    {
      matched,
      spam,
      facts: {
        is_verified_purchase: input.isVerified,
        rating: input.rating,
        has_media: input.hasMedia,
        body_length: (input.body ?? '').length,
        author_review_count_published: input.authorPublishedCount,
        is_guest: input.isGuest,
        locale: input.locale,
        source: input.source,
      },
      authorFlagged: input.authorFlagged === true,
      external: input.external?.verdict ?? null,
    },
    settings,
  );
  const has = matched.length > 0;

  const masked = status === 'published' && has && settings.profanity_action === 'mask';
  return {
    status,
    reason,
    title: masked ? mask(input.title, matched) : input.title,
    body: masked ? mask(input.body, matched) : input.body,
    original: masked ? { title: input.title, body: input.body } : null,
    autoModeration: {
      profanity: { matched },
      spam_score: spam.score,
      signals: spam.signals,
      author_flagged: input.authorFlagged === true,
      external: input.external ?? null,
      decision: status,
      rules_evaluated: evaluated,
    },
  };
}
