import type { ApiClientOptions } from '@commerce/api-client';
import type { ProductType } from '@commerce/contracts';
import { useQuery } from '@tanstack/react-query';
import { Card } from '../../../shared/form';
import { useT } from '../../../shared/i18n';
import { typeProductsQuery } from '../api/queries';
import { productTypesMessages as m } from '../lib/messages';
import { isOption, orderedRows } from './assignments-card';

/**
 * Card "Preview" (§12.6, Admin mode): the product editor's cards in group order and the variant
 * picker's axes. The Storefront mode is F06.14 (v1.1).
 */
export function PreviewCard({ type }: { type: ProductType }) {
  const t = useT();
  const sections = new Map<string, { name: string; attributes: string[] }>();
  for (const entry of orderedRows(type, 'product')) {
    const key = entry.group?.id ?? '';
    const section = sections.get(key) ?? {
      name: entry.group?.name ?? t(m.preview.ungrouped),
      attributes: [],
    };
    section.attributes.push(entry.attribute.name);
    sections.set(key, section);
  }
  const axes = orderedRows(type, 'variant')
    .filter(isOption)
    .map((entry) => entry.attribute.name);
  return (
    <Card title={t(m.cards.preview)}>
      <div className="flex flex-col gap-3 text-sm" data-testid="type-preview">
        <div className="flex flex-col gap-2">
          <span className="text-muted-fg text-xs font-medium">{t(m.preview.editor)}</span>
          {[...sections.entries()].map(([key, section]) => (
            <div key={key} className="border-border rounded border p-2">
              <p className="font-medium">{section.name}</p>
              <p className="text-muted-fg text-xs">{section.attributes.join(', ')}</p>
            </div>
          ))}
        </div>
        <div className="flex flex-col gap-1">
          <span className="text-muted-fg text-xs font-medium">{t(m.preview.picker)}</span>
          <p>
            {type.has_variants && axes.length > 0
              ? axes.join(t(m.cells.axesJoin))
              : t(m.preview.noOptions)}
          </p>
        </div>
      </div>
    </Card>
  );
}

/** Card "Products using this type" (§12.6): the count, the first five and "View all". */
export function ProductsCard({
  type,
  client,
  environmentId,
  base,
  productsHref,
  canReadProducts,
  onOpen,
}: {
  type: ProductType;
  client: ApiClientOptions;
  environmentId: string;
  base: string;
  productsHref: string;
  canReadProducts: boolean;
  onOpen: (href: string) => void;
}) {
  const t = useT();
  const products = useQuery({
    ...typeProductsQuery(client, environmentId, type.id),
    enabled: canReadProducts && type.product_count > 0,
  });
  const link = (href: string, label: string, className = '') => (
    <a
      href={href}
      className={`hover:underline ${className}`}
      onClick={(event) => {
        event.preventDefault();
        onOpen(href);
      }}
    >
      {label}
    </a>
  );
  return (
    <Card title={t(m.cards.products)}>
      <p className="num text-sm">{t(m.productsCard.count, { count: type.product_count })}</p>
      {(products.data?.items ?? []).length > 0 ? (
        <ul className="flex flex-col gap-1 text-sm">
          {(products.data?.items ?? []).map((product) => (
            <li key={product.id}>{link(`${base}/products/${product.id}`, product.name)}</li>
          ))}
        </ul>
      ) : null}
      {canReadProducts && type.product_count > 0
        ? link(productsHref, t(m.productsCard.viewAll), 'text-sm font-medium')
        : null}
    </Card>
  );
}
