import { sql } from '@commerce/db';
import {
  belongsTo,
  records,
  touched,
  type PersonalDataSection,
} from '../customers/privacy/personal-data.js';

/** F14 §8.16, §8.17 the tax exemptions of a person (F12): they justify the tax of past orders. */
export const taxExemptionData: PersonalDataSection = {
  section: 'tax_exemptions',
  module: 'F12',
  async export(subject) {
    return [
      {
        name: 'tax_exemptions',
        records: await records(sql`
          select kind, reason, certificate_number, issuing_country, valid_from, valid_until, status
          from tax_exemption where ${belongsTo(subject, sql`customer_id`)} order by created_at`),
      },
    ];
  },
  async erase(subject) {
    const kept = await touched(sql`
      update tax_exemption set reason_note = null
      where ${belongsTo(subject, sql`customer_id`)}`);
    return kept === 0
      ? { records: 0 }
      : { records: 0, retained: { records: kept, reason: 'accounting' } };
  },
};
