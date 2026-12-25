import { sql } from '@commerce/db';
import {
  belongsTo,
  records,
  touched,
  type PersonalDataSection,
} from '../customers/privacy/personal-data.js';

/**
 * BR-F22-049, F14 §8.16, §8.17: the searches a person made signed in, and on erasure the ones the
 * same visitors made signed out too. The rows stay, so the daily aggregates do as well.
 */
export const searchData: PersonalDataSection = {
  section: 'searches',
  module: 'F22',
  async export(subject) {
    return [
      {
        name: 'searches',
        records: await records(sql`
          select created_at, query_raw as query, locale, result_count, click_count
          from search_query_log
          where ${belongsTo(subject, sql`customer_id`)} and query_raw is not null
          order by created_at`),
      },
    ];
  },
  async erase(subject) {
    if (subject.customerId === null) return { records: 0 };
    return {
      records: await touched(sql`
        with visitors as (
          select distinct visitor_id from search_query_log
          where customer_id = ${subject.customerId}::uuid and visitor_id is not null)
        update search_query_log set
          customer_id = null, visitor_id = null, session_id = null, ip_truncated = null
        where customer_id = ${subject.customerId}::uuid
          or (customer_id is null and session_id in (select visitor_id from visitors))`),
    };
  },
};
