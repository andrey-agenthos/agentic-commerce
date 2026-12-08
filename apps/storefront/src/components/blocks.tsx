import type { LayoutAssetValue, LayoutReference } from '@commerce/contracts';
import type { BlockProps } from '@commerce/sdk-storefront/react';
import Link from 'next/link';
import type { categoryTile, productCard, promo } from '../layouts/definitions';

// Block components of the reference storefront. Every visible string comes from the layout's
// fields or from catalog data, never from code (01 §17).

export function AssetImage({ value }: { value: LayoutAssetValue | undefined }) {
  if (!value?.asset) return null;
  return (
    <img
      src={value.asset.url}
      alt={value.alt ?? value.asset.alt ?? ''}
      width={value.asset.width}
      height={value.asset.height}
    />
  );
}

export function ReferenceCard({ reference }: { reference: LayoutReference }) {
  const product = reference.product;
  const name = product?.name ?? reference.category?.name ?? reference.slug ?? reference.id;
  const body = (
    <>
      {product?.thumbnail ? (
        <img src={product.thumbnail.url} alt={product.thumbnail.alt ?? product.name} />
      ) : null}
      <span>{name}</span>
    </>
  );
  return (
    <article data-available={reference.available}>
      {reference.href === null ? body : <Link href={reference.href}>{body}</Link>}
    </article>
  );
}

export function Promo({ block }: BlockProps<typeof promo>) {
  const { headline, image, cta } = block.fields;
  return (
    <div className="promo">
      <AssetImage value={image} />
      <h2>{headline}</h2>
      {cta?.href ? (
        <Link
          href={cta.href}
          {...(cta.open_in_new_tab ? { target: '_blank', rel: 'noopener noreferrer' } : {})}
        >
          {cta.label}
        </Link>
      ) : null}
    </div>
  );
}

export function ProductCard({ block }: BlockProps<typeof productCard>) {
  return <ReferenceCard reference={block.fields.product} />;
}

export function CategoryTile({ block }: BlockProps<typeof categoryTile>) {
  return (
    <div className="category-tile">
      <AssetImage value={block.fields.image} />
      <ReferenceCard reference={block.fields.category} />
    </div>
  );
}
