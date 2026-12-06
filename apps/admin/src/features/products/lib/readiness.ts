import type { Product } from '@commerce/contracts';

export type ReadinessIssue =
  | { kind: 'required_attributes'; count: number }
  | { kind: 'no_media' }
  | { kind: 'no_price'; channel: string }
  | { kind: 'no_channel' };

/** What stands between a draft and a sellable product (§12.3 header): the publish gate and the rest. */
export function readinessIssues(product: Product): ReadinessIssue[] {
  const issues: ReadinessIssue[] = [];
  if (product.missing_required_count > 0)
    issues.push({ kind: 'required_attributes', count: product.missing_required_count });
  if (product.media.length === 0) issues.push({ kind: 'no_media' });
  if (product.channel_listings.length === 0) issues.push({ kind: 'no_channel' });
  for (const listing of product.channel_listings) {
    const priced = product.variants.some((variant) =>
      variant.channel_listings.some(
        (entry) => entry.channel === listing.channel && entry.price !== null,
      ),
    );
    if (!priced) issues.push({ kind: 'no_price', channel: listing.channel });
  }
  return issues;
}
