// Small storefront references shared by the product summary (F07 §9.5) and the F08 storefront
// operations. They live in a leaf module because `storefront-category.ts` and
// `storefront-collection.ts` import the product summary; their public homes re-export them.
import { z } from 'zod';

/** `/c/<slug_path>` is the storefront URL of a category (F08 §8.2). */
export const StorefrontBreadcrumbSchema = z.object({
  id: z.string(),
  name: z.string(),
  slug: z.string(),
  url_path: z.string(),
});

/** A visible brand as a product card shows it: localized name and slug (F08 §9.5). */
export const StorefrontBrandSummarySchema = z.object({
  id: z.string(),
  name: z.string(),
  slug: z.string(),
});
export type StorefrontBrandSummary = z.infer<typeof StorefrontBrandSummarySchema>;
