import { and, db, eq, schema, sql } from '@commerce/db';
import { loadReviewSettings } from './review-settings.js';

// F14 §8.14 schema.org fragment of a product's reviews (slice F14.12; AC-F14-21), for the JSON-LD
// that F07/F21 render: `aggregateRating` and up to `structured_data_max_reviews` reviews.

export type ReviewStructuredData = {
  aggregateRating?: {
    '@type': 'AggregateRating';
    ratingValue: string;
    reviewCount: number;
    ratingCount: number;
    bestRating: '5';
    worstRating: '1';
  };
  review?: {
    '@type': 'Review';
    author: { '@type': 'Person'; name: string };
    datePublished: string;
    reviewRating: { '@type': 'Rating'; ratingValue: string; bestRating: '5' };
    name?: string;
    reviewBody?: string;
    inLanguage: string;
  }[];
};

/** Empty when structured data is off or the product has fewer reviews than the minimum. */
export async function reviewStructuredData(
  environmentId: string,
  productId: string,
  locale: string,
): Promise<ReviewStructuredData> {
  const settings = await loadReviewSettings(environmentId);
  if (!settings.structured_data_enabled) return {};
  const [summary] = await db
    .select()
    .from(schema.productRatingSummary)
    .where(
      and(
        eq(schema.productRatingSummary.environment_id, environmentId),
        eq(schema.productRatingSummary.product_id, productId),
      ),
    )
    .limit(1);
  if (!summary || summary.review_count < settings.structured_data_min_reviews) return {};
  const out: ReviewStructuredData = {
    aggregateRating: {
      '@type': 'AggregateRating',
      ratingValue: Number(summary.rating_average).toFixed(2),
      reviewCount: summary.review_count,
      ratingCount: summary.review_count,
      bestRating: '5',
      worstRating: '1',
    },
  };
  if (settings.structured_data_max_reviews === 0) return out;
  // Incentivized and merchant-written reviews stay out of `review[]` (Google's guidelines).
  const language = locale.split('-')[0] ?? locale;
  const rows = await db.execute<{
    author_name: string;
    published_at: Date | string;
    rating: number;
    title: string | null;
    body: string | null;
    locale: string;
  }>(sql`
    select author_name, published_at, rating, title, body, locale from product_review
     where environment_id = ${environmentId}::uuid and product_id = ${productId}::uuid
       and status = 'published' and deleted_at is null
       and not is_incentivized and source not in ('admin', 'import')
     order by (split_part(locale, '-', 1) = ${language}) desc, is_featured desc,
              helpful_count - not_helpful_count desc, published_at desc
     limit ${settings.structured_data_max_reviews}`);
  if (rows.rows.length > 0) {
    out.review = rows.rows.map((row) => ({
      '@type': 'Review' as const,
      author: { '@type': 'Person' as const, name: row.author_name },
      datePublished: new Date(row.published_at).toISOString().slice(0, 10),
      reviewRating: {
        '@type': 'Rating' as const,
        ratingValue: String(row.rating),
        bestRating: '5' as const,
      },
      ...(row.title ? { name: row.title } : {}),
      ...(row.body ? { reviewBody: row.body } : {}),
      inLanguage: row.locale,
    }));
  }
  return out;
}
