import { encodePublicId } from '@commerce/contracts';
import { db, eq, inArray, schema, sql } from '@commerce/db';

// F19 §8.1.5 GDPR erasure of the F19 data of one customer (slice F19.35). Consent keeps its
// status and time as proof but loses the address hash, IP and browser; messages keep what
// reporting counts but no address, subject or body. Suppression entries stay: an erased address
// must still be blocked.

/** Runs in the environment scope. Idempotent: a second run finds nothing left to clear. */
export async function eraseCustomerData(customerId: string): Promise<void> {
  const messages = db
    .select({ id: schema.message.id })
    .from(schema.message)
    .where(eq(schema.message.customer_id, customerId));
  await db.delete(schema.messageContent).where(inArray(schema.messageContent.message_id, messages));
  await db
    .update(schema.messageEvent)
    .set({ url: null, ip_hash: null, user_agent_hash: null, detail: {} })
    .where(inArray(schema.messageEvent.message_id, messages));
  await db
    .update(schema.message)
    .set({
      to_address: null,
      to_address_hash: null,
      recipient_domain_group: null,
      subject: null,
      tracked_links: [],
      render_data: {},
      send_options: {},
      error_message: null,
    })
    .where(eq(schema.message.customer_id, customerId));
  await db
    .update(schema.messagingConsent)
    .set({ address_hash: null, ip_address: null, user_agent: null })
    .where(eq(schema.messagingConsent.customer_id, customerId));
  await db
    .update(schema.messagingConsentEvent)
    .set({ address_hash: null, ip_address: null, user_agent: null })
    .where(eq(schema.messagingConsentEvent.customer_id, customerId));
  // Stored domain events still waiting for (or done with) a notification hold the address.
  await db
    .update(schema.notificationTrigger)
    .set({ data: sql`'{}'::jsonb` })
    .where(
      inArray(schema.notificationTrigger.subject_id, [
        customerId,
        encodePublicId('cus', customerId),
      ]),
    );
  await db.delete(schema.customerProfile).where(eq(schema.customerProfile.customer_id, customerId));
}
