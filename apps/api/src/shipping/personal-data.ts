import { sql } from '@commerce/db';
import {
  records,
  touched,
  type DataSubject,
  type PersonalDataSection,
} from '../customers/privacy/personal-data.js';
import { ordersOfPerson } from '../orders/fulfillment-lookup.js';

/**
 * F14 §8.16, §8.17 the recipient on the shipping labels of a person's orders (F17). Runs before the
 * orders section, which removes the email a guest's orders are found by.
 */
const labelsOf = (subject: DataSubject) => sql`order_id in ${ordersOfPerson(subject)}`;

export const shipmentData: PersonalDataSection = {
  section: 'shipments',
  module: 'F17',
  async export(subject) {
    return [
      {
        name: 'labels',
        records: await records(sql`
          select carrier, service_name, status, tracking_number, recipient_address,
            recipient_email, recipient_phone, purchased_at, delivered_at
          from shipment_label where ${labelsOf(subject)} order by created_at`),
      },
    ];
  },
  async erase(subject) {
    return {
      records: await touched(sql`
        update shipment_label set recipient_email = null, recipient_phone = null,
          recipient_address = jsonb_build_object(
            'country', recipient_address -> 'country', 'city', recipient_address -> 'city')
        where ${labelsOf(subject)}`),
    };
  },
};
