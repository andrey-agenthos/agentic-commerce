import { db, schema, sql } from '@commerce/db';
import { captureConsent, normalizeAddress } from '../automations/consent.js';
import type { AutomationDependencies } from '../automations/ports.js';
import { enqueueMessage } from '../automations/sending.js';
import type {
  BackInStockConsent,
  BackInStockMessage,
  BackInStockOutcome,
  BackInStockSender,
} from './ports.js';

// F10.12 §8.14: the F19 side of notify-me. A request becomes one transactional message rendered
// from the published `back_in_stock` template of its channel; F19's dispatch job sends it (and
// drops it when the address is suppressed). Consent of signed-in shoppers is recorded for topic
// `back_in_stock`, and channel-level when they also opted in to marketing (§9.10).

export const BACK_IN_STOCK_TEMPLATE = 'back_in_stock';

type Actor = { requestId: string; principal: { actor: { type: string; id: string | null } } };

export class F19BackInStockSender implements BackInStockSender {
  readonly configured = true;

  constructor(private readonly deps: AutomationDependencies) {}

  async send(
    environmentId: string,
    actor: Actor,
    message: BackInStockMessage,
  ): Promise<BackInStockOutcome> {
    if (message.deliveryChannel === 'push') return { status: 'not_configured' };
    const channel = message.deliveryChannel;
    const [template] = await db
      .select({ id: schema.messageTemplate.id })
      .from(schema.messageTemplate)
      .where(
        sql`${schema.messageTemplate.key} = ${BACK_IN_STOCK_TEMPLATE}
          and ${schema.messageTemplate.kind} = 'message'
          and ${schema.messageTemplate.channel} = ${channel}
          and ${schema.messageTemplate.archived_at} is null
          and ${schema.messageTemplate.published_version_id} is not null`,
      )
      .limit(1);
    if (!template) return { status: 'not_configured' };
    const raw = channel === 'email' ? message.email : message.phone;
    let address: string | null = null;
    if (raw) {
      try {
        address = normalizeAddress(channel, raw, channel);
      } catch {
        return { status: 'failed', error: 'invalid_address' };
      }
    } else if (!message.customerId) {
      return { status: 'failed', error: 'no_address' };
    }
    try {
      const { row } = await enqueueMessage(this.deps, actor, environmentId, {
        channel,
        messageClass: 'transactional',
        customerId: message.customerId,
        address,
        sourceType: 'api',
        templateId: template.id,
        locale: message.locale,
        data: { trigger: message.data, ...message.data },
        idempotencyKey: `snr:${message.requestId}`,
      });
      return { status: 'queued', messageId: row.id };
    } catch (error) {
      return { status: 'retry', error: error instanceof Error ? error.message : String(error) };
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
