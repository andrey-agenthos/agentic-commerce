import { db, eq, schema } from '@commerce/db';
import type { OperationContext } from '../gateway/handlers.js';
import { loadAccountSettings } from './account-settings.js';
import type { CustomerDependencies } from './ports.js';
import { issueSession } from './shopper-sessions.js';

// 03 C-26 d: internal `customer.token_exchange(customer_id, audience, source)`. A short session
// (`auth_method = token_exchange`, at most 2 h, no remember-me) for a customer another trusted
// flow already identified, such as the hosted checkout handoff (F30 BR-F30-22). Emits
// `customer.signed_in` with that method through `issueSession`.

export const TOKEN_EXCHANGE_MAX_HOURS = 2;

export class CustomerTokenExchange {
  constructor(private readonly deps: CustomerDependencies) {}

  /** The session token, or null when the customer has no login or is not active. */
  async exchange(
    context: OperationContext,
    customerId: string,
    channelId: string | null,
  ): Promise<string | null> {
    const [customer] = await db
      .select({ status: schema.customer.status })
      .from(schema.customer)
      .where(eq(schema.customer.id, customerId));
    if (customer?.status !== 'active') return null;
    const [login] = await db
      .select({ id: schema.customerLogin.id })
      .from(schema.customerLogin)
      .where(eq(schema.customerLogin.customer_id, customerId));
    if (!login) return null;
    const settings = await loadAccountSettings(context.environment?.id ?? '');
    const session = await issueSession(
      this.deps,
      context,
      {
        ...settings,
        session_ttl_without_remember_hours: Math.min(
          settings.session_ttl_without_remember_hours,
          TOKEN_EXCHANGE_MAX_HOURS,
        ),
      },
      {
        loginId: login.id,
        customerId,
        method: 'token_exchange',
        rememberMe: false,
        channelId,
        ip: context.request.ip,
        userAgent: context.request.userAgent,
      },
    );
    return session.token;
  }
}
