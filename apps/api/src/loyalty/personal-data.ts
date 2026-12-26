import { sql } from '@commerce/db';
import {
  belongsTo,
  records,
  touched,
  type PersonalDataSection,
} from '../customers/privacy/personal-data.js';

// F14 §8.16, §8.17 the loyalty data of a person (F20). `customer.deleted` already closed the
// member and their referrals (E21); the points ledger stays for the books, under a customer id
// that names nobody any more.

export const loyaltyData: PersonalDataSection = {
  section: 'loyalty',
  module: 'F20',
  async export(subject) {
    const mine = belongsTo(subject, sql`m.customer_id`);
    return [
      {
        name: 'membership',
        records: await records(sql`
          select p.name as program, m.status, m.enrolled_at, m.balance_available, m.balance_pending,
            m.lifetime_points_earned, m.lifetime_points_redeemed, t.name as tier, m.closed_at
          from loyalty_member m join loyalty_program p on p.id = m.program_id
          left join loyalty_tier t on t.id = m.tier_id
          where ${mine} order by m.enrolled_at`),
      },
      {
        name: 'points',
        records: await records(sql`
          select m.occurred_at, m.entry_type, m.points, m.balance_after_available,
            case when m.is_note_public then m.note end as note
          from loyalty_points_ledger m where ${mine} order by m.occurred_at`),
      },
      {
        name: 'referrals',
        records: await records(sql`
          select r.source, r.status, r.created_at, r.rewarded_at, c.code
          from referral r join referral_code c on c.id = r.referral_code_id
          where ${belongsTo(subject, sql`r.referrer_customer_id`)} order by r.created_at`),
      },
    ];
  },
  async erase(subject) {
    const invited = await touched(sql`
      update referral set referee_email = null, referee_email_normalized = null
      where (referee_email is not null or referee_email_normalized is not null)
        and ${belongsTo(subject, sql`referee_customer_id`, sql`referee_email`)}`);
    if (subject.customerId === null) return { records: invited };
    const invitations = await touched(sql`
      delete from referral_invitation where customer_id = ${subject.customerId}::uuid`);
    // A code somebody chose may spell their name.
    const codes = await touched(sql`
      update referral_code set code = 'ERASED-' || right(replace(id::text, '-', ''), 20), status = 'disabled',
        updated_at = now()
      where customer_id = ${subject.customerId}::uuid and is_vanity and code not like 'ERASED-%'`);
    const notes = await touched(sql`
      update loyalty_points_ledger set note = null
      where customer_id = ${subject.customerId}::uuid and note is not null`);
    const [ledger] = await records(sql`
      select count(*)::int as n from loyalty_points_ledger
      where customer_id = ${subject.customerId}::uuid`);
    const kept = Number(ledger?.['n'] ?? 0);
    return {
      records: invited + invitations + codes + notes,
      ...(kept === 0 ? {} : { retained: { records: kept, reason: 'accounting' as const } }),
    };
  },
};
