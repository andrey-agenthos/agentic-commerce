import { sql } from '@commerce/db';
import {
  belongsTo,
  records,
  touched,
  type PersonalDataSection,
} from '../customers/privacy/personal-data.js';
import { productNames, variantSkus } from '../products/personal-data.js';

/** F10 §5.14, F14 §8.16, §8.17: the back-in-stock requests of a person. */
export const stockNotificationData: PersonalDataSection = {
  section: 'back_in_stock',
  module: 'F10',
  async export(subject) {
    return [
      {
        name: 'back_in_stock',
        records: await records(sql`
          select p.name as product, v.sku, r.email, r.status, r.created_at, r.notified_at,
            r.expires_at
          from stock_notification_request r
          left join ${productNames} p on p.id = r.product_id
          left join ${variantSkus} v on v.id = r.variant_id
          where ${belongsTo(subject, sql`r.customer_id`, sql`r.email`)} order by r.created_at`),
      },
    ];
  },
  async erase(subject) {
    return {
      records: await touched(sql`
        delete from stock_notification_request
        where ${belongsTo(subject, sql`customer_id`, sql`email`)}`),
    };
  },
};
