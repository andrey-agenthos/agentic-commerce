import { db, sql } from '@commerce/db';
import type { EventContext } from '../attributes/support.js';
import { dispatchNotification } from '../automations/notifications.js';
import type { AutomationDependencies } from '../automations/ports.js';
import type { EnvironmentKind } from '../gateway/ports.js';
import type { GiftCardMail, GiftCardMailer, GiftCardMailOutcome } from './ports.js';

// F13.13 the F19 side of gift card delivery: the code goes out as the transactional notification
// `gift_card.delivery` (F19 §8.16; the catalog entry has no event trigger, F13 dispatches it
// in-process). The message is queued; F19's dispatch job sends it and its `message.*` events
// come back to F13's `gift_card_delivery` consumer. Idempotent per card and send number.

export const GIFT_CARD_DELIVERY_NOTIFICATION = 'gift_card.delivery';

async function environmentOf(id: string) {
  const found = await db.execute<{ organization_id: string; store_id: string; type: string }>(
    sql`select organization_id, store_id, type from environment where id = ${id}`,
  );
  const row = found.rows[0];
  return row
    ? {
        id,
        organizationId: row.organization_id,
        storeId: row.store_id,
        kind: row.type as EnvironmentKind,
      }
    : null;
}

export class F19GiftCardMailer implements GiftCardMailer {
  constructor(private readonly deps: AutomationDependencies) {}

  async send(
    environmentId: string,
    actor: EventContext,
    mail: GiftCardMail,
  ): Promise<GiftCardMailOutcome> {
    const environment = await environmentOf(environmentId);
    if (!environment) return { status: 'failed', error: 'no_environment' };
    try {
      // A savepoint: a failed enqueue must not abort the caller's transaction.
      const result = await db.transaction(() =>
        dispatchNotification(
          this.deps,
          null,
          environment,
          {
            key: GIFT_CARD_DELIVERY_NOTIFICATION,
            eventId: `${mail.giftCardId}:${String(mail.attempt)}`,
            recipient: { email: mail.email },
            data: { gift_card: mail.giftCard },
            salesChannelId: mail.channelId,
            locale: mail.locale,
            subjectId: mail.giftCardId,
          },
          actor,
        ),
      );
      const message = result.messages[0];
      if (message) return { status: 'queued', messageId: message.id };
      // Off, superseded by a journey or without a template: wait for the merchant.
      if (result.skipped.length > 0) return { status: 'not_configured' };
      return { status: 'failed', error: 'no_address' };
    } catch (error) {
      return { status: 'retry', error: error instanceof Error ? error.message : String(error) };
    }
  }
}
