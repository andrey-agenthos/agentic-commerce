import { sql } from '@commerce/db';
import {
  belongsTo,
  records,
  touched,
  type PersonalDataSection,
} from '../customers/privacy/personal-data.js';
import { eraseCustomerData } from './erasure.js';

// F14 §8.16, §8.17 the messages, consents and audiences of a person (F19).

export const messagingData: PersonalDataSection = {
  section: 'messages',
  module: 'F19',
  async export(subject) {
    const mine = belongsTo(subject, sql`m.customer_id`);
    return [
      {
        name: 'consents',
        records: await records(sql`
          select m.channel, m.status, m.source, m.consented_at, m.revoked_at, m.consent_text,
            m.ip_address, m.user_agent
          from messaging_consent m where ${mine} order by m.created_at`),
      },
      {
        name: 'messages',
        records: await records(sql`
          select m.channel, m.message_class, m.to_address, m.subject, m.status, m.sent_at,
            m.delivered_at, m.first_opened_at, m.first_clicked_at
          from message m where ${mine} order by m.queued_at`),
      },
      {
        name: 'audiences',
        records: await records(sql`
          select s.name, m.entered_at, m.exited_at
          from segment_membership m join segment s on s.id = m.segment_id
          where ${mine} order by m.entered_at`),
      },
    ];
  },
  async erase(subject) {
    if (subject.customerId === null) return { records: 0 };
    const mine = sql`customer_id = ${subject.customerId}::uuid`;
    const [found] = await records(sql`
      select (select count(*)::int from message where ${mine}) as messages,
        (select count(*)::int from messaging_consent where ${mine}) as consents`);
    await eraseCustomerData(subject.customerId);
    const audiences = await touched(sql`delete from segment_membership where ${mine}`);
    // The deletion ended their automations; what those remembered goes too.
    const automations = await touched(sql`
      update journey_enrollment set context = '{}' where ${mine} and context <> '{}'`);
    const consents = Number(found?.['consents'] ?? 0);
    return {
      records: Number(found?.['messages'] ?? 0) + audiences + automations,
      ...(consents === 0
        ? {}
        : { retained: { records: consents, reason: 'consent_proof' as const } }),
    };
  },
};
