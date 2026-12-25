import { randomBytes } from 'node:crypto';
import { db, eq, schema, sql } from '@commerce/db';
import { environmentOf } from '../../attributes/support.js';
import type { ReviewCatalog } from '../review-ports.js';
import { loadReviewSettings } from '../review-settings.js';
import { recompute } from '../review-summary.js';
import { belongsTo, records, touched, type PersonalDataSection } from './personal-data.js';
import { productNames, variantSkus } from '../../products/personal-data.js';

// F14 §8.16, §8.17 the data F14 itself holds: profile, address book, sessions, timeline,
// wishlists and reviews.

const EVENT_PII_KEYS = ['email', 'previous_email', 'new_email', 'ip', 'phone', 'name'];

const reviewData = (catalog: ReviewCatalog): PersonalDataSection => ({
  section: 'reviews',
  module: 'F14',
  async export(subject) {
    const mine = belongsTo(subject, sql`r.customer_id`, sql`r.author_email`);
    return [
      {
        name: 'reviews',
        records: await records(sql`
          select p.name as product, r.rating, r.title, r.body, r.author_name, r.author_location,
            r.status, r.is_verified_purchase, r.locale, r.created_at, r.published_at
          from product_review r left join ${productNames} p on p.id = r.product_id
          where ${mine} and r.deleted_at is null order by r.created_at`),
      },
    ];
  },
  async erase(subject, run) {
    const mine = belongsTo(subject, sql`customer_id`, sql`author_email`);
    const published = run.eraseReviewContent
      ? await records(sql`
          select distinct product_id::text as id from product_review
          where ${mine} and status = 'published' and deleted_at is null`)
      : [];
    // The text of a review stays (it is about the product) unless the request asks for it too.
    const content = run.eraseReviewContent
      ? sql`, title = null, body = null, status = 'rejected'`
      : sql``;
    const reviews = await touched(sql`
      update product_review set author_name = 'Anonymous', author_email = null,
        author_location = null, author_erased = true, submitted_ip = null,
        submitted_user_agent = null, customer_id = null, version = version + 1,
        updated_at = now() ${content}
      where ${mine}`);
    if (published.length > 0) {
      const environmentId = environmentOf(run.context).id;
      const settings = await loadReviewSettings(environmentId);
      for (const row of published) {
        await recompute(run.context, environmentId, String(row['id']), {
          catalog,
          priorWeight: settings.bayesian_prior_weight,
          now: run.now,
        });
      }
    }
    const requests = await touched(sql`
      update review_request set customer_id = null, email = null, token_hash = null,
        status = case status when 'scheduled' then 'skipped' else status end,
        skip_reason = case status when 'scheduled' then 'customer_erased' else skip_reason end
      where ${belongsTo(subject, sql`customer_id`, sql`email`)}`);
    if (subject.customerId === null) return { records: reviews + requests };
    const votes = await touched(sql`
      delete from review_vote where customer_id = ${subject.customerId}::uuid`);
    const reports = await touched(sql`
      delete from review_report where customer_id = ${subject.customerId}::uuid`);
    return { records: reviews + requests + votes + reports };
  },
});

const wishlistData: PersonalDataSection = {
  section: 'wishlists',
  module: 'F14',
  async export(subject) {
    return [
      {
        name: 'wishlists',
        records: await records(sql`
          select w.name, w.description, w.is_default, w.visibility, w.created_at,
            p.name as product, v.sku, i.quantity, i.note, i.added_at
          from wishlist w
          left join wishlist_item i on i.wishlist_id = w.id
          left join ${productNames} p on p.id = i.product_id
          left join ${variantSkus} v on v.id = i.variant_id
          where ${belongsTo(subject, sql`w.customer_id`)}
          order by w.created_at, i.sort`),
      },
    ];
  },
  async erase(subject) {
    return {
      records: await touched(
        sql`delete from wishlist where ${belongsTo(subject, sql`customer_id`)}`,
      ),
    };
  },
};

/** The customer itself. Runs last: the other sections find their records by its id and email. */
const profileData: PersonalDataSection = {
  section: 'profile',
  module: 'F14',
  async export(subject) {
    const mine = belongsTo(subject, sql`customer_id`);
    const [profile, addresses, groups, sessions, activity] = [
      await records(sql`
        select email, is_email_confirmed, first_name, last_name, phone, locale, birth_date, gender,
          company_name, vat_id, status, source, is_guest_profile, tags, orders_count,
          first_order_at, last_order_at, last_login_at, created_at, metadata
        from customer where ${belongsTo(subject, sql`id`)}`),
      await records(sql`
        select label, first_name, last_name, company_name, street_address_1, street_address_2,
          city, city_area, postal_code, country, country_area, phone, vat_id, last_used_at,
          created_at
        from customer_address where ${mine} order by created_at`),
      await records(sql`
        select g.name, m.added_at, m.valid_until
        from customer_group_member m join customer_group g on g.id = m.customer_group_id
        where ${belongsTo(subject, sql`m.customer_id`)} and g.is_storefront_visible
        order by g.name`),
      await records(sql`
        select device_label, user_agent, ip_address, auth_method, created_at, last_used_at,
          revoked_at
        from customer_session where ${mine} order by created_at`),
      await records(sql`
        select type, occurred_at, ip_address, data
        from customer_event where ${mine} order by occurred_at`),
    ];
    return [
      { name: 'profile', records: profile },
      { name: 'addresses', records: addresses },
      { name: 'groups', records: groups },
      { name: 'sessions', records: sessions },
      { name: 'activity', records: activity },
    ];
  },
  async erase(subject) {
    const id = subject.customerId;
    if (id === null) return { records: 0 };
    const [current] = await db
      .select({ erased_at: schema.customer.erased_at })
      .from(schema.customer)
      .where(eq(schema.customer.id, id))
      .for('update');
    if (!current || current.erased_at !== null) return { records: 0 };
    let count = 1;
    const mine = sql`customer_id = ${id}::uuid`;
    await db.execute(sql`
      update customer set
        email = ${`erased-${randomBytes(6).toString('hex')}@invalid.invalid`},
        is_email_confirmed = false, first_name = null, last_name = null, phone = null,
        is_phone_confirmed = false, birth_date = null, gender = null, company_name = null,
        vat_id = null, vat_id_status = 'unvalidated', vat_id_validated_at = null, note = null,
        disabled_reason = null, tags = '{}', metadata = '{}', private_metadata = '{}',
        external_reference = null, default_billing_address_id = null,
        default_shipping_address_id = null, status = 'erased', erased_at = now(),
        deleted_at = coalesce(deleted_at, now()), erasure_scheduled_for = null,
        version = version + 1, updated_at = now()
      where id = ${id}::uuid`);
    for (const table of [
      'customer_address',
      'customer_session',
      'customer_token',
      // Its sign-in identities go with it.
      'customer_login',
      'customer_note',
      'customer_group_member',
    ]) {
      count += await touched(sql`delete from ${sql.identifier(table)} where ${mine}`);
    }
    count += await touched(sql`
      update customer_event set ip_address = null, data = data - ${sql.param(EVENT_PII_KEYS)}::text[]
      where ${mine}`);
    return { records: count };
  },
};

/** F14's own sections, after those of every other module. */
export const customerSections = (catalog: ReviewCatalog): PersonalDataSection[] => [
  reviewData(catalog),
  wishlistData,
  profileData,
];
