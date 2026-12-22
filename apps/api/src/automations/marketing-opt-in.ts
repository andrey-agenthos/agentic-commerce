import type { OperationContext } from '../gateway/handlers.js';
import { captureConsent } from './consent.js';
import type { AutomationDependencies } from './ports.js';

// F19 `consent.capture` for the marketing box of other modules (03 C-28): F14 registration and F15
// checkout call this port with the text the shopper saw. An unticked box calls nothing.

export type MarketingOptInInput = {
  /** A known customer (raw uuid), or the email of a shopper who has none yet. */
  customer: { id: string } | { email: string };
  source: 'signup_form' | 'checkout';
  consentText: string | null;
  channelId: string | null;
};

export interface MarketingOptIn {
  capture(context: OperationContext, input: MarketingOptInInput): Promise<void>;
}

/** The F19 implementation; `AutomationsModule` provides it. */
export class MarketingOptInService implements MarketingOptIn {
  constructor(private readonly deps: AutomationDependencies) {}

  async capture(context: OperationContext, input: MarketingOptInInput): Promise<void> {
    const environment = context.environment;
    if (!environment) return;
    const customer =
      'id' in input.customer
        ? await this.deps.customers.byId(environment.id, input.customer.id)
        : await this.deps.customers.ensureByEmail(context, input.customer.email);
    // No email, or a store that keeps no guest profiles: there is nobody to subscribe.
    if (!customer?.email) return;
    await captureConsent(
      this.deps,
      environment.id,
      {
        requestId: context.requestId,
        principal: context.principal,
        ...(context.via ? { via: context.via } : {}),
        ip: context.request.ip,
        userAgent: context.request.userAgent,
      },
      {
        customer,
        channel: 'email',
        topicKeys: null,
        source: input.source,
        consentText: input.consentText,
        channelId: input.channelId,
      },
    );
  }
}

/** The caller's side: bound at start-up when the automations module is loaded. */
export class LateBoundMarketingOptIn implements MarketingOptIn {
  #target: MarketingOptIn | undefined;
  bind(target: MarketingOptIn): void {
    this.#target ??= target;
  }
  capture(context: OperationContext, input: MarketingOptInInput): Promise<void> {
    return this.#target?.capture(context, input) ?? Promise.resolve();
  }
}
