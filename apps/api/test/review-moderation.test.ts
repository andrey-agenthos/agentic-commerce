import { describe, expect, it } from 'vitest';
import {
  moderate,
  profanityMatches,
  spamSignals,
  type ModerationInput,
  type ModerationSettings,
} from '../src/customers/review-moderation.js';
import { builtinProfanity, wordVariants } from '../src/customers/review-profanity.js';

/** F14.13 §8.13: built-in dictionaries, leetspeak, the IP and account-age signals, flagged authors. */

const settings: ModerationSettings = {
  auto_publish_mode: 'rules',
  auto_publish_rules: {
    publish_if: {
      match: 'all',
      conditions: [
        { field: 'is_verified_purchase', op: 'eq', value: true },
        { field: 'rating', op: 'gte', value: 4 },
        { field: 'profanity_matched', op: 'eq', value: false },
        { field: 'spam_score', op: 'lt', value: 0.5 },
      ],
    },
    always_hold_if_author_flagged: true,
  },
  profanity_filter_enabled: true,
  profanity_custom_words: [],
  profanity_allow_words: [],
  profanity_action: 'hold',
  spam_filter_enabled: true,
  spam_hold_threshold: 0.5,
  spam_reject_threshold: 0.9,
};

const review = (overrides: Partial<ModerationInput> = {}): ModerationInput => ({
  title: null,
  body: 'Odlična klupa, stabilna i čvrsta.',
  rating: 5,
  locale: 'bs',
  source: 'storefront',
  isVerified: true,
  isGuest: false,
  hasMedia: false,
  authorPublishedCount: 0,
  duplicate: false,
  ...overrides,
});

describe('built-in profanity (F14.13)', () => {
  it('uses the dictionary of the base locale, English otherwise', () => {
    expect(builtinProfanity('hr-HR')).toContain('kurac');
    expect(builtinProfanity('sr')).toContain('kurac');
    expect(builtinProfanity('fr')).toContain('shit');
  });

  it('reads leetspeak, separators and stretched letters as the word', () => {
    expect([...wordVariants('sh1t')]).toContain('shit');
    expect([...wordVariants('f.u.c.k')]).toContain('fuck');
    expect([...wordVariants('Shiiiit!')]).toContain('shit');
    expect(profanityMatches('Kakvo SR@NJE', settings, 'bs')).toEqual(['sranje']);
  });

  it('matches whole words only and honours the allow-list', () => {
    expect(profanityMatches('Dickens je pisao knjige; scunthorpe', settings, 'en')).toEqual([]);
    expect(profanityMatches('idiot', settings, 'bs')).toEqual(['idiot']);
    expect(
      profanityMatches('idiot', { ...settings, profanity_allow_words: ['Idiot'] }, 'bs'),
    ).toEqual([]);
  });

  it('keeps honest complaints out of the dictionary', () => {
    expect(profanityMatches('Prevara, smeće od proizvoda, scam!', settings, 'bs')).toEqual([]);
  });

  it('masks leetspeak too and keeps the punctuation around it', () => {
    const result = moderate(review({ body: 'Super, sr@nje! cijena.' }), {
      ...settings,
      auto_publish_mode: 'always',
      profanity_action: 'mask',
    });
    expect(result.status).toBe('published');
    expect(result.body).toBe('Super, ******! cijena.');
    expect(result.original?.body).toBe('Super, sr@nje! cijena.');
  });
});

describe('spam signals about the author (F14.13)', () => {
  it('adds 0.5 for the third review from one IP in 10 minutes', () => {
    expect(spamSignals(review({ recentFromIp: 1 })).signals).not.toContain('ip_rate');
    const third = spamSignals(review({ recentFromIp: 2 }));
    expect(third.signals).toContain('ip_rate');
    expect(third.score).toBe(0.5);
    expect(moderate(review({ recentFromIp: 2 }), settings).reason).toBe('spam');
  });

  it('adds 0.2 for an account younger than 10 minutes, unless the purchase is verified', () => {
    expect(spamSignals(review({ authorAgeMinutes: 3 })).signals).not.toContain('new_account');
    const fresh = spamSignals(review({ authorAgeMinutes: 3, isVerified: false }));
    expect(fresh.signals).toContain('new_account');
    expect(spamSignals(review({ authorAgeMinutes: 30, isVerified: false })).signals).toEqual([]);
  });
});

describe('always_hold_if_author_flagged (F14.13)', () => {
  it('holds a review the rules would publish when the author is flagged', () => {
    const held = moderate(review({ authorFlagged: true }), settings);
    expect(held.status).toBe('pending');
    expect(held.reason).toBe('other');
    expect(held.autoModeration['author_flagged']).toBe(true);
  });

  it('publishes when the rule is off', () => {
    const rules = {
      ...(settings.auto_publish_rules as object),
      always_hold_if_author_flagged: false,
    };
    const result = moderate(review({ authorFlagged: true }), {
      ...settings,
      auto_publish_rules: rules,
    });
    expect(result.status).toBe('published');
  });
});

describe('the external verdict (F14.13 §8.13 step 5)', () => {
  const external = (verdict: 'publish' | 'hold' | 'reject') => ({
    verdict,
    reason: null,
    scores: {},
    error: null,
  });

  it('rejects or holds a review the rules would publish', () => {
    expect(moderate(review({ external: external('publish') }), settings).status).toBe('published');
    expect(moderate(review({ external: external('hold') }), settings)).toMatchObject({
      status: 'pending',
      reason: 'external_moderation',
    });
    expect(moderate(review({ external: external('reject') }), settings)).toMatchObject({
      status: 'rejected',
      reason: 'external_moderation',
    });
  });

  it('never publishes what the filters hold, and keeps their reason', () => {
    const held = moderate(review({ recentFromIp: 2, external: external('publish') }), settings);
    expect(held).toMatchObject({ status: 'pending', reason: 'spam' });
  });

  it('rejects also when nothing is published automatically, and holds then without a reason', () => {
    const manual = { ...settings, auto_publish_mode: 'never' as const };
    expect(moderate(review({ external: external('reject') }), manual).status).toBe('rejected');
    expect(moderate(review({ external: external('hold') }), manual).reason).toBeNull();
  });
});
