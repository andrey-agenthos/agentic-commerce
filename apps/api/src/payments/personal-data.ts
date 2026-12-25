import { sql } from '@commerce/db';
import {
  belongsTo,
  records,
  touched,
  type DataSubject,
  type PersonalDataSection,
} from '../customers/privacy/personal-data.js';

// F14 §8.16, §8.17 the payments of a person (F16). The amounts and the provider references are
// accounting records and stay; who paid and from where goes. Saved payment methods join when F16
// stores them.

/** Parts of `method_details` that name the payer. */
const PAYER_KEYS = ['payer', 'payer_name', 'payer_email', 'holder', 'holder_name', 'email', 'name'];

const paymentsOf = (subject: DataSubject) => belongsTo(subject, sql`customer_id`);

export const paymentData: PersonalDataSection = {
  section: 'payments',
  module: 'F16',
  async export(subject) {
    return [
      {
        name: 'payments',
        records: await records(sql`
          select created_at, name as method, method_type, state, currency, requested_amount,
            charged_amount, refunded_amount, method_details, customer_ip_address
          from payment_transaction where ${paymentsOf(subject)} order by created_at`),
      },
    ];
  },
  async erase(subject) {
    const kept = await touched(sql`
      update payment_transaction set customer_ip_address = null, risk_details = null,
        method_details = method_details - ${sql.param(PAYER_KEYS)}::text[]
      where ${paymentsOf(subject)}`);
    return kept === 0
      ? { records: 0 }
      : { records: kept, retained: { records: kept, reason: 'accounting' } };
  },
};
