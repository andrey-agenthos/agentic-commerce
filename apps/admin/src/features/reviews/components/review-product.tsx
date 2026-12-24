import type { Review } from '@commerce/contracts';
import { useQuery } from '@tanstack/react-query';
import { getRouteApi, useRouter } from '@tanstack/react-router';
import { ImageOff } from 'lucide-react';
import { useT } from '../../../shared/i18n';
import { cn } from '../../../shared/ui';
import { thumbnailsQuery } from '../api/queries';
import { reviewsMessages as m } from '../lib/messages';

const storeRoute = getRouteApi('/$orgSlug/$storeSlug/$envSlug');

/** `/{org}/{store}/{env}`: the base of links to products, orders and customers. */
export function useStoreBase(): string {
  const { orgSlug, storeSlug, envSlug } = storeRoute.useParams();
  return `/${orgSlug}/${storeSlug}/${envSlug}`;
}

/** The organization slug, for the `X-Organization` header of org operations (audit history). */
export function useOrgSlug(): string {
  return storeRoute.useParams().orgSlug;
}

/** Preview URLs of the thumbnails of the reviews' products, by asset id (one request). */
export function useThumbnails(
  environmentId: string,
  reviews: readonly Pick<Review, 'product'>[],
): Map<string, string> {
  const router = useRouter();
  const { api } = router.options.context;
  const ids = reviews.flatMap((review) =>
    review.product?.thumbnail ? [review.product.thumbnail] : [],
  );
  const query = useQuery(thumbnailsQuery(api, environmentId, ids));
  return query.data ?? new Map<string, string>();
}

/**
 * The reviewed product of §12.6 / §12.7: thumbnail, name (a link to the product) and the variant.
 * `compact` is the table cell.
 */
export function ReviewProduct({
  review,
  thumbnails,
  compact = false,
}: {
  review: Pick<Review, 'product' | 'product_id' | 'variant'>;
  thumbnails: Map<string, string>;
  compact?: boolean;
}) {
  const t = useT();
  const base = useStoreBase();
  const product = review.product;
  const url = product?.thumbnail ? thumbnails.get(product.thumbnail) : undefined;
  const size = compact ? 'size-8' : 'size-12';
  return (
    <span className="flex min-w-0 items-center gap-2" data-testid="review-product">
      {url === undefined ? (
        <span
          role="img"
          aria-label={t(m.panel.noThumbnail)}
          className={cn(
            'bg-subtle text-muted-fg flex shrink-0 items-center justify-center rounded',
            size,
          )}
        >
          <ImageOff aria-hidden="true" className="size-4" />
        </span>
      ) : (
        <img
          src={url}
          alt={t(m.panel.thumbnail, { name: product?.name ?? '' })}
          className={cn('bg-subtle shrink-0 rounded object-cover', size)}
        />
      )}
      <span className="flex min-w-0 flex-col">
        {product === null ? (
          <span className="text-muted-fg">{t(m.panel.productGone)}</span>
        ) : (
          <a
            href={`${base}/products/${product.id}`}
            className={cn('truncate underline-offset-2 hover:underline', !compact && 'font-medium')}
          >
            {product.name}
          </a>
        )}
        {review.variant?.name ? (
          <span className="text-muted-fg truncate text-xs">
            {t(m.panel.variant, { name: review.variant.name })}
          </span>
        ) : null}
      </span>
    </span>
  );
}
