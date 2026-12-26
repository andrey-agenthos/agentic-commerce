import { sql } from '@commerce/db';
import {
  belongsTo,
  records,
  touched,
  type PersonalDataSection,
} from '../customers/privacy/personal-data.js';

// F14 §8.16, §8.17 the checkouts of a person (F15). Open ones are cleared and expire at once, so
// `checkout.expire` gives their reservations back; completed ones live on as orders.

export const checkoutData: PersonalDataSection = {
  section: 'checkouts',
  module: 'F15',
  async export(subject) {
    const mine = belongsTo(subject, sql`c.customer_id`, sql`c.email`);
    return [
      {
        name: 'open_checkouts',
        records: await records(sql`
          select c.created_at, c.last_activity_at, c.email, c.phone, c.shipping_address,
            c.billing_address, c.customer_note, c.gift_message, c.currency,
            c.total_gross_amount as total,
            (select coalesce(jsonb_agg(jsonb_build_object(
              'product', l.product_name, 'variant', l.variant_name, 'sku', l.sku,
              'quantity', l.quantity) order by l.sort_index), '[]'::jsonb)
              from checkout_line l where l.checkout_id = c.id) as lines
          from checkout c
          where ${mine} and c.status = 'active' order by c.created_at`),
      },
    ];
  },
  async erase(subject) {
    const mine = belongsTo(subject, sql`customer_id`, sql`email`);
    await touched(sql`
      update checkout_delivery set phone = null
      where phone is not null and checkout_id in (select id from checkout where ${mine})`);
    return {
      records: await touched(sql`
        update checkout set customer_id = null, email = null, phone = null, shipping_address = null,
          billing_address = null, customer_note = null, gift_message = null,
          purchase_order_number = null, ip_address = null, user_agent = null, visitor_id = null,
          recovery_token = null, attribution = '{}', metadata = '{}', private_metadata = '{}',
          expires_at = case status when 'active' then now() else expires_at end,
          version = version + 1, updated_at = now()
        where ${mine}`),
    };
  },
};
