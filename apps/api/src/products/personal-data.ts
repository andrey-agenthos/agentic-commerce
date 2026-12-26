import { sql } from '@commerce/db';
import {
  records,
  touched,
  type DataSubject,
  type PersonalDataSection,
} from '../customers/privacy/personal-data.js';
import { orderLinesOfPerson } from '../orders/fulfillment-lookup.js';

/** What a customer reads instead of ids in an export (F14 §8.16): joined by other modules' sections. */
export const productNames = sql`(select id, name from product)`;
export const variantSkus = sql`(select id, sku from product_variant)`;

const linksOf = (subject: DataSubject) => sql`order_line_id in ${orderLinesOfPerson(subject)}`;

/** F14 §8.16, §8.17 the download links of the digital goods a person bought (F07). */
export const downloadData: PersonalDataSection = {
  section: 'downloads',
  module: 'F07',
  async export(subject) {
    return [
      {
        name: 'downloads',
        records: await records(sql`
          select status, download_count, first_downloaded_at, last_downloaded_at, last_download_ip,
            expires_at, created_at
          from digital_download_link where ${linksOf(subject)} order by created_at`),
      },
    ];
  },
  async erase(subject) {
    return {
      records: await touched(sql`
        update digital_download_link set last_download_ip = null
        where last_download_ip is not null and ${linksOf(subject)}`),
    };
  },
};
