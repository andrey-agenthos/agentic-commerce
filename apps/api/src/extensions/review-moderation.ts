import { reviewModerateByApp } from '@commerce/contracts';
import { currentScope } from '@commerce/db';
import type { ExternalVerdict } from '../customers/review-moderation.js';
import {
  NoReviewModerationApps,
  type ModeratedReview,
  type ReviewModerationApps,
} from '../customers/review-ports.js';
import type { SyncExtensionClient } from './client.js';

const STRICTNESS = { publish: 0, hold: 1, reject: 2 } as const;

/**
 * F14's `ReviewModerationApps` over the sync extension framework (F04.11): asks every active app
 * subscribed to `review.moderate` and keeps the strictest verdict. A failed call counts as `hold`.
 */
export class AppReviewModeration implements ReviewModerationApps {
  constructor(private readonly client: SyncExtensionClient) {}

  async verdict(
    review: ModeratedReview,
    autoModeration: Record<string, unknown>,
  ): Promise<ExternalVerdict> {
    const none = await new NoReviewModerationApps().verdict();
    const scope = currentScope();
    if (scope?.kind !== 'environment') return none;
    const outcomes = await this.client.callChain(
      reviewModerateByApp,
      { environment: { id: scope.environmentId, organizationId: scope.organizationId } },
      // Reviews have no media until storefront uploads exist (F09, F14.12).
      { review: { ...review, media: [] }, auto_moderation: autoModeration },
    );
    const verdicts = outcomes.map((outcome): ExternalVerdict =>
      outcome.ok
        ? {
            verdict: outcome.value.verdict,
            reason: outcome.value.reason ?? null,
            scores: outcome.value.scores ?? {},
            error: null,
          }
        : { verdict: 'hold', reason: null, scores: {}, error: outcome.reason },
    );
    return (
      verdicts.reduce<ExternalVerdict | null>(
        (strictest, next) =>
          strictest === null || STRICTNESS[next.verdict] > STRICTNESS[strictest.verdict]
            ? next
            : strictest,
        null,
      ) ?? none
    );
  }
}
