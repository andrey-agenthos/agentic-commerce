// What must hold before a one-time email is scheduled or sent (§9.6 errors).
import { automationError, broadcastError, decodePublicId } from '@commerce/contracts';
import { findTemplate, publishedVersionOf } from '../automations/templates.js';
import { findTopic } from '../automations/consent.js';
import { db, eq, schema } from '@commerce/db';
import type { MessageDispatcher, DispatchEnvironment } from '../automations/sending.js';
import type { BroadcastRow } from './store.js';

const SCHEDULE_LEAD_MS = 5 * 60 * 1000;

export const tooSoon = (sendAt: Date, now: Date) =>
  sendAt.getTime() - now.getTime() < SCHEDULE_LEAD_MS;

/** The published version of an email that needs nothing but the customer and the shop. */
async function sendableVersion(templateId: string | null) {
  if (!templateId) throw broadcastError('BROADCAST_INCOMPLETE', 'template_id');
  const [template] = await db
    .select()
    .from(schema.messageTemplate)
    .where(eq(schema.messageTemplate.id, templateId))
    .limit(1);
  if (!template || template.archived_at !== null) {
    throw broadcastError('BROADCAST_INCOMPLETE', 'template_id');
  }
  const version = await publishedVersionOf(template);
  if (
    !version ||
    template.channel !== 'email' ||
    template.kind !== 'message' ||
    version.required_objects.length > 0
  ) {
    throw broadcastError('BROADCAST_EMAIL_UNSUITABLE', 'template_id', {
      objects: version?.required_objects ?? [],
    });
  }
  return version;
}

/** The default type of email of a one-time email (§5.23). */
export async function promotionsTopic(environmentId: string): Promise<string> {
  return (await findTopic(environmentId, 'key:promotions', { field: 'topic_id' })).id;
}

/** The values to pin: the email text of now and the type of email. */
export async function assertSendable(
  dispatcher: MessageDispatcher,
  environment: DispatchEnvironment,
  row: BroadcastRow,
): Promise<{ template_version_id: string; topic_id: string }> {
  if (row.audience.include_segment_ids.length === 0) {
    throw broadcastError('BROADCAST_INCOMPLETE', 'audience');
  }
  const version = await sendableVersion(row.template_id);
  const route = await dispatcher.route({
    channel: 'email',
    message_class: 'marketing',
    sender_identity_id: row.sender_identity_id,
  });
  // As for automations: test environments may send with an unverified address.
  const unverified = !route.sender && (environment.kind === 'production' || !route.config);
  if (!route.config || unverified) throw automationError('SENDER_NOT_VERIFIED');
  return {
    template_version_id: version.id,
    topic_id: row.topic_id ?? (await promotionsTopic(environment.id)),
  };
}

export function templateUuid(ref: string | null): string | null {
  if (ref === null) return null;
  const id = decodePublicId('tpl', ref);
  if (!id) throw broadcastError('BROADCAST_INCOMPLETE', 'template_id');
  return id;
}

export async function assertTemplateExists(ref: string): Promise<void> {
  await findTemplate(ref, { field: 'template_id' });
}
