import {
  checkoutError,
  decodePublicId,
  type checkoutExpire,
  type checkoutRecoveryLink,
  type checkoutRecoveryLinksRevoke,
} from '@commerce/contracts';
import { db, eq, schema, sql } from '@commerce/db';
import { writeAudit } from '../attributes/support.js';
import type { OperationContext, OperationHandler } from '../gateway/handlers.js';
import { expireRow } from './lifecycle.js';
import type { CheckoutDependencies } from './ports.js';
import { presentAdminCheckout } from './present.js';
import { recoveryLink } from './recovery.js';
import { loadCheckoutSettings } from './settings.js';
import { linesOf } from './pricing/pipeline.js';
import { KeyChannelAccess } from '../products/ports.js';
import { loadAdminCheckout, selectCheckout, type CheckoutRow } from './store.js';

// F15 §9.4 staff operations on checkouts (slice F15.13): recovery links for support chats, their
// revocation, and expiring checkouts by hand.

const DAY_MS = 24 * 60 * 60 * 1000;
const keyChannels = new KeyChannelAccess();

export function checkoutAdminHandlers(deps: CheckoutDependencies) {
  async function audit(
    context: OperationContext,
    operation: string,
    row: CheckoutRow,
    extra?: Record<string, unknown>,
  ) {
    await writeAudit(deps.audit, context, {
      operation,
      action: 'update',
      resource: { type: 'checkout', id: row.id, display: row.email ?? row.id },
      ...(extra ? { context: extra } : {}),
    });
  }

  const recoveryLinkCreate: OperationHandler<typeof checkoutRecoveryLink> = async (
    input,
    context,
  ) => {
    const row = await loadAdminCheckout(context, input.id);
    if (row.status !== 'active') throw checkoutError('CHECKOUT_NOT_ACTIVE', 'id');
    const settings = await loadCheckoutSettings(row.channel_id);
    const now = deps.now();
    const link = await recoveryLink(row, 'staff_link', {
      master: deps.recoveryKey,
      ttlDays: settings.recovery_token_ttl_days,
      now,
      production: context.environment?.kind === 'production',
    });
    await audit(context, 'checkout.recovery_link', row);
    const expires = new Date(
      Math.floor(now.getTime() / 1000) * 1000 + settings.recovery_token_ttl_days * DAY_MS,
    );
    return { url: link.url, token: link.token, expires_at: expires.toISOString() };
  };

  const recoveryLinksRevoke: OperationHandler<typeof checkoutRecoveryLinksRevoke> = async (
    input,
    context,
  ) => {
    const found = await loadAdminCheckout(context, input.id);
    const [row] = await db
      .update(schema.checkout)
      .set({ recovery_token: null, version: sql`${schema.checkout.version} + 1` })
      .where(eq(schema.checkout.id, found.id))
      .returning();
    const current = row ?? found;
    await audit(context, 'checkout.recovery_links_revoke', current);
    return presentAdminCheckout(current, await linesOf(current.id));
  };

  const expire: OperationHandler<typeof checkoutExpire> = async (input, context) => {
    const restriction = await keyChannels.allowed(context);
    const skipped: { id: string; reason: 'not_found' | 'not_active' }[] = [];
    let expired = 0;
    for (const ref of new Set(input.ids)) {
      const id = decodePublicId('chk', ref);
      const row = id === undefined ? undefined : await selectCheckout(id, true);
      if (!row || (restriction && !restriction.has(row.channel_id))) {
        skipped.push({ id: ref, reason: 'not_found' });
        continue;
      }
      if (row.status !== 'active') {
        skipped.push({ id: ref, reason: 'not_active' });
        continue;
      }
      await expireRow(deps, context, row, 'admin');
      await audit(context, 'checkout.expire', row, { reason: input.reason });
      expired += 1;
    }
    return { expired, skipped };
  };

  return { recoveryLinkCreate, recoveryLinksRevoke, expire };
}
