import { sql } from '@commerce/db';
import {
  belongsTo,
  records,
  touched,
  type DataSubject,
  type PersonalDataSection,
} from '../customers/privacy/personal-data.js';

// F14 §8.16, §8.17 gift cards, store credit and voucher uses of a person (F13). Balances and the
// ledgers stay for the books; the person is taken off them. Codes are never exported.

/** Cards issued to the person, and cards somebody sent to their email. */
const cardsOf = (subject: DataSubject) =>
  subject.email === null
    ? belongsTo(subject, sql`issued_to_customer_id`)
    : sql`(${belongsTo(subject, sql`issued_to_customer_id`, sql`issued_to_email`)}
        or recipient_email = ${subject.email}::citext)`;

export const giftCardAndCreditData: PersonalDataSection = {
  section: 'gift_cards_and_credit',
  module: 'F13',
  async export(subject) {
    return [
      {
        name: 'gift_cards',
        records: await records(sql`
          select code_last4, status, currency, initial_balance_amount, current_balance_amount,
            expires_at, recipient_name, recipient_email, sender_name, personal_message, created_at
          from gift_card where ${cardsOf(subject)} order by created_at`),
      },
      {
        name: 'store_credit',
        records: await records(sql`
          select occurred_at, type, source, amount, currency, balance_after_amount,
            customer_visible_note
          from store_credit_transaction where ${belongsTo(subject, sql`customer_id`)}
          order by occurred_at`),
      },
      {
        name: 'voucher_uses',
        records: await records(sql`
          select code, status, discount_amount, currency, redeemed_at, created_at
          from voucher_redemption
          where ${belongsTo(subject, sql`customer_id`, sql`customer_email`)} order by created_at`),
      },
    ];
  },
  async erase(subject) {
    const cards = await touched(sql`
      update gift_card set issued_to_customer_id = null, issued_to_email = null,
        recipient_name = null, recipient_email = null, sender_name = null, personal_message = null,
        version = version + 1, updated_at = now()
      where ${cardsOf(subject)}`);
    const codes = await touched(sql`
      update voucher_code set assigned_customer_id = null, assigned_email = null
      where ${belongsTo(subject, sql`assigned_customer_id`, sql`assigned_email`)}`);
    // Uses keep the customer id, which names nobody any more, so limits still count.
    const uses = await touched(sql`
      update voucher_redemption set customer_email = null
      where customer_email is not null
        and ${belongsTo(subject, sql`customer_id`, sql`customer_email`)}`);
    const promotions = await touched(sql`
      update promotion_redemption set customer_email = null
      where customer_email is not null
        and ${belongsTo(subject, sql`customer_id`, sql`customer_email`)}`);
    const [ledger] = await records(sql`
      select count(*)::int as n from store_credit_transaction
      where ${belongsTo(subject, sql`customer_id`)}`);
    const kept = Number(ledger?.['n'] ?? 0);
    return {
      records: cards + codes + uses + promotions,
      ...(kept === 0 ? {} : { retained: { records: kept, reason: 'accounting' as const } }),
    };
  },
};
