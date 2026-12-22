// F19 §12.0.3 *Check and send*: how many of an audience would get a marketing email now and why
// the others would not, asked in bulk. The order of the checks is that of the dispatcher (§8.13,
// automations/sending.ts), which decides again for every customer when the email is sent.
import { db, inArray, schema, sql } from '@commerce/db';
import { consentAllows, customerAddress, hashOf } from '../automations/consent.js';
import { listAudienceCustomerIds } from '../automations/audiences.js';
import type { AutomationDependencies } from '../automations/ports.js';
import {
  allowlisted,
  CAP_COUNTED,
  type MessageDispatcher,
  type DispatchEnvironment,
} from '../automations/sending.js';
import { ensureSettings } from '../automations/store.js';
import { customerCards } from '../customers/match-rules.js';

const CHUNK = 1000;
const MAX_DEFER_MS = 24 * 60 * 60 * 1000;

const chunks = <T>(items: readonly T[]): T[][] =>
  Array.from({ length: Math.ceil(items.length / CHUNK) }, (_, i) =>
    items.slice(i * CHUNK, (i + 1) * CHUNK),
  );

const uuids = (ids: readonly string[]) =>
  sql`array[${sql.join(
    ids.map((id) => sql`${id}`),
    sql`, `,
  )}]::uuid[]`;

/** Everyone in any of the audiences now (raw customer uuids); an unknown audience is NOT_FOUND. */
export async function audienceMembers(
  environmentId: string,
  segmentIds: readonly string[],
  now: Date,
): Promise<string[]> {
  const members = new Set<string>();
  for (const id of segmentIds) {
    for (const customer of await listAudienceCustomerIds(environmentId, id, now)) {
      members.add(customer);
    }
  }
  return [...members];
}

export type Eligibility = {
  count: number;
  will_receive: number;
  skipped: number;
  skipped_by_reason: { reason: schema.MessageDropReason; count: number }[];
};

/** Customers a frequency cap would drop now (BR-F19-80; a delay of up to 24 h is no skip). */
async function capped(ids: readonly string[], now: Date): Promise<Set<string>> {
  const policies = (
    await db
      .select()
      .from(schema.frequencyCapPolicy)
      .where(sql`${schema.frequencyCapPolicy.is_active}`)
  ).filter(
    (policy) =>
      (policy.channel === 'any' || policy.channel === 'email') && policy.applies_to !== 'journeys',
  );
  const out = new Set<string>();
  for (const policy of policies) {
    const since = new Date(now.getTime() - policy.window_seconds * 1000);
    for (const batch of chunks(ids)) {
      const found = await db.execute<{ id: string; oldest: string | Date }>(sql`
        select customer_id::text as id, min(coalesce(sent_at, queued_at)) as oldest
          from message
         where customer_id = any(${uuids(batch)}) and message_class = 'marketing'
           and is_test = false
           and status in (${sql.join(
             CAP_COUNTED.map((s) => sql`${s}`),
             sql`, `,
           )})
           and coalesce(sent_at, queued_at) > ${since}
           ${policy.channel === 'any' ? sql`` : sql`and channel = ${policy.channel}`}
           ${policy.applies_to === 'broadcasts' ? sql`and source_type = 'broadcast'` : sql``}
         group by customer_id
        having count(*) >= ${policy.max_messages}`);
      for (const row of found.rows) {
        if (policy.on_exceed === 'delay') {
          const frees = new Date(row.oldest).getTime() + policy.window_seconds * 1000;
          if (frees - now.getTime() <= MAX_DEFER_MS) continue;
        }
        out.add(row.id);
      }
    }
  }
  return out;
}

export async function checkEligibility(
  deps: AutomationDependencies,
  dispatcher: MessageDispatcher,
  environment: DispatchEnvironment,
  input: { members: readonly string[]; topicId: string | null; senderIdentityId: string | null },
): Promise<Eligibility> {
  const now = deps.now();
  const { members } = input;
  const settings = await ensureSettings(environment.id);
  const reasons = new Map<string, schema.MessageDropReason>();
  const skip = (id: string, reason: schema.MessageDropReason) => {
    if (!reasons.has(id)) reasons.set(id, reason);
  };

  const addresses = new Map<string, string>();
  for (const batch of chunks(members)) {
    for (const card of await customerCards(batch)) {
      const address = customerAddress(
        { email: card.email } as Parameters<typeof customerAddress>[0],
        'email',
      );
      if (address) addresses.set(card.id, address);
    }
  }
  const sunset = (settings.sunset_policy as { enabled?: boolean }).enabled === true;
  const [topic] = input.topicId
    ? await db
        .select({ default_status: schema.subscriptionTopic.default_status })
        .from(schema.subscriptionTopic)
        .where(sql`${schema.subscriptionTopic.id} = ${input.topicId}`)
        .limit(1)
    : [];

  for (const batch of chunks(members)) {
    const hashes = new Map<string, string>();
    for (const id of batch) {
      const address = addresses.get(id);
      if (environment.kind !== 'production') {
        if (!address || !allowlisted(settings, 'email', address)) skip(id, 'sandbox_blocked');
      }
      if (settings.is_marketing_paused) skip(id, 'marketing_paused');
      if (!address) skip(id, 'no_address');
      else hashes.set(id, hashOf(deps, environment.id, address));
    }
    const hashList = [...new Set(hashes.values())];
    const suppressed = new Set(
      hashList.length === 0
        ? []
        : (
            await db
              .select({
                hash: schema.suppressionEntry.address_hash,
                expires: schema.suppressionEntry.expires_at,
              })
              .from(schema.suppressionEntry)
              .where(
                sql`${schema.suppressionEntry.channel} = 'email'
                    and ${schema.suppressionEntry.is_active}
                    and ${inArray(schema.suppressionEntry.address_hash, hashList)}`,
              )
          )
            .filter((row) => !row.expires || row.expires.getTime() > now.getTime())
            .map((row) => row.hash),
    );
    const consents = await db
      .select({
        customer_id: schema.messagingConsent.customer_id,
        topic_id: schema.messagingConsent.topic_id,
        status: schema.messagingConsent.status,
      })
      .from(schema.messagingConsent)
      .where(
        sql`${schema.messagingConsent.channel} = 'email'
            and ${inArray(schema.messagingConsent.customer_id, [...batch])}`,
      );
    const byCustomer = Map.groupBy(consents, (row) => row.customer_id);
    const sunsetted = sunset
      ? new Set(
          (
            await db
              .select({ id: schema.customerProfile.customer_id })
              .from(schema.customerProfile)
              .where(
                sql`${schema.customerProfile.engagement_status} = 'sunset'
                    and ${inArray(schema.customerProfile.customer_id, [...batch])}`,
              )
          ).map((row) => row.id),
        )
      : new Set<string>();
    for (const id of batch) {
      const hash = hashes.get(id);
      if (hash && suppressed.has(hash)) skip(id, 'suppressed');
      const allowed = consentAllows(
        byCustomer.get(id) ?? [],
        'email',
        input.topicId,
        topic?.default_status,
      );
      if (!allowed) skip(id, 'no_consent');
      if (sunsetted.has(id)) skip(id, 'sunset');
    }
  }
  const limited = await capped(
    members.filter((id) => !reasons.has(id)),
    now,
  );
  for (const id of limited) skip(id, 'frequency_cap');

  const route = await dispatcher.route({
    channel: 'email',
    message_class: 'marketing',
    sender_identity_id: input.senderIdentityId,
  });
  if (!route.config || !route.sender) {
    const reason = route.config
      ? (route.reason ?? 'channel_not_configured')
      : 'channel_not_configured';
    for (const id of members) skip(id, reason);
  }

  const totals = new Map<schema.MessageDropReason, number>();
  for (const reason of reasons.values()) totals.set(reason, (totals.get(reason) ?? 0) + 1);
  return {
    count: members.length,
    will_receive: members.length - reasons.size,
    skipped: reasons.size,
    skipped_by_reason: [...totals]
      .map(([reason, count]) => ({ reason, count }))
      .sort((a, b) => b.count - a.count || a.reason.localeCompare(b.reason)),
  };
}
