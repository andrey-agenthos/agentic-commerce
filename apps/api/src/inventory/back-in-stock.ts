import { notificationEntry } from '@commerce/contracts';
import { db, sql } from '@commerce/db';
import { captureConsent, normalizeAddress } from '../automations/consent.js';
import {
  dispatchNotification,
  effectiveSetting,
  type NotificationRecipient,
} from '../automations/notifications.js';
import type { AutomationDependencies } from '../automations/ports.js';
import { messageRoute } from '../automations/sending.js';
import type { EnvironmentKind } from '../gateway/ports.js';
import type {
  BackInStockConsent,
  BackInStockDelivery,
  BackInStockMessage,
  BackInStockOutcome,
  BackInStockSender,
} from './ports.js';

// F10.12 §8.14: the F19 side of notify-me. A request goes out once as the transactional
// notification `stock.back_in_stock` (F19 §8.16; F10 dispatches it in-process, one per request);
// F19's dispatch job sends the queued message (and drops it when the address is suppressed).
// Consent of signed-in shoppers is recorded for topic `back_in_stock`, and channel-level when
// they also opted in to marketing (§9.10).

export const BACK_IN_STOCK_NOTIFICATION = 'stock.back_in_stock';

type Actor = { requestId: string; principal: { actor: { type: string; id: string | null } } };

async function environmentOf(id: string) {
  const found = await db.execute<{ organization_id: string; store_id: string; type: string }>(
    sql`select organization_id, store_id, type from environment where id = ${id}`,
  );
  const row = found.rows[0];
  if (!row) throw new Error('no_environment');
  return {
    id,
    organizationId: row.organization_id,
    storeId: row.store_id,
    kind: row.type as EnvironmentKind,
  };
}

export class F19BackInStockSender implements BackInStockSender {
  readonly configured = true;

  constructor(private readonly deps: AutomationDependencies) {}

  /** Checked before a message is queued: F19 drops a message it has no provider for. */
  async delivery(
    deliveryChannel: 'email' | 'sms' | 'push',
    channelId: string | null,
  ): Promise<BackInStockDelivery> {
    const entry = notificationEntry(BACK_IN_STOCK_NOTIFICATION);
    // F19 delivers no push yet (F19.23).
    if (!entry || deliveryChannel === 'push') return 'not_configured';
    const setting = await effectiveSetting(entry, deliveryChannel, channelId);
    if (setting.supersededByJourneyId) return 'superseded';
    if (!setting.isEnabled) return 'off';
    const route = await messageRoute({
      channel: deliveryChannel,
      message_class: entry.messageClass,
      sender_identity_id: setting.senderIdentityId,
    });
    return route.config && route.sender ? 'ready' : 'not_configured';
  }

  async send(
    environmentId: string,
    actor: Actor,
    message: BackInStockMessage,
  ): Promise<BackInStockOutcome> {
    const channel = message.deliveryChannel;
    if (channel === 'push' || (await this.delivery(channel, message.channelId)) !== 'ready') {
      return { status: 'not_configured' };
    }
    const recipient = await this.#recipient(environmentId, channel, message);
    if (typeof recipient === 'string') return { status: 'failed', error: recipient };
    try {
      const environment = await environmentOf(environmentId);
      // A savepoint: a failed enqueue must not abort the wave's transaction.
      const result = await db.transaction(() =>
        dispatchNotification(
          this.deps,
          null,
          environment,
          {
            key: BACK_IN_STOCK_NOTIFICATION,
            eventId: message.requestId,
            recipient,
            channel,
            data: message.data,
            salesChannelId: message.channelId,
            locale: message.locale,
            subjectId: message.requestId,
          },
          actor,
        ),
      );
      const queued = result.messages[0];
      return queued ? { status: 'queued', messageId: queued.id } : { status: 'not_configured' };
    } catch (error) {
      return { status: 'retry', error: error instanceof Error ? error.message : String(error) };
    }
  }

  /** The customer, unless the request names an address of its own; a string is the refusal. */
  async #recipient(
    environmentId: string,
    channel: 'email' | 'sms',
    message: BackInStockMessage,
  ): Promise<NotificationRecipient | string> {
    const raw = channel === 'email' ? message.email : message.phone;
    if (message.customerId) {
      const customer = await this.deps.customers.byId(environmentId, message.customerId);
      const own = channel === 'email' ? customer?.email : customer?.phone;
      if (customer && (!raw || own?.toLowerCase() === raw.toLowerCase())) {
        return { customerId: customer.id };
      }
    }
    if (!raw) return 'no_address';
    try {
      const address = normalizeAddress(channel, raw, channel);
      return channel === 'email' ? { email: address } : { phone: address };
    } catch {
      return 'invalid_address';
    }
  }

  async recordConsent(
    environmentId: string,
    actor: Actor,
    consent: BackInStockConsent,
  ): Promise<string | null> {
    if (!consent.customerId) return null;
    const customer = await this.deps.customers.byId(environmentId, consent.customerId);
    if (!customer) return null;
    const source = consent.source === 'admin' ? 'admin' : 'signup_form';
    const proof = { ...actor, ip: consent.ip, userAgent: consent.userAgent };
    try {
      const status = await captureConsent(this.deps, environmentId, proof, {
        customer,
        channel: consent.deliveryChannel,
        topicKeys: ['back_in_stock'],
        source,
        consentText: consent.consentTextVersion,
        sourceDetail: 'notify_me',
      });
      if (consent.marketing) {
        await captureConsent(this.deps, environmentId, proof, {
          customer,
          channel: consent.deliveryChannel,
          topicKeys: null,
          source,
          consentText: consent.consentTextVersion,
          sourceDetail: 'notify_me',
        });
      }
      return `back_in_stock:${status}`;
    } catch {
      return null;
    }
  }
}
