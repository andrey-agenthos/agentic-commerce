import type { ProductType } from '@commerce/contracts';
import { useT } from '../../../shared/i18n';
import type { CellContext } from '../../../shared/list';
import { encodeFilter } from '../../../shared/list';
import { productTypesMessages as m } from '../lib/messages';

/** Name and slug (F06 §12.5). */
export function NameCell({ row, context }: { row: ProductType; context: CellContext }) {
  return (
    <span className="flex flex-col">
      <a
        className="font-medium hover:underline"
        href={context.href}
        onClick={(event) => {
          event.preventDefault();
          context.onOpen(context.href);
        }}
      >
        {row.name}
      </a>
      <span className="text-muted-fg num text-xs">{row.slug}</span>
    </span>
  );
}

/** "Color × Size" or "Single variant". */
export function VariantsCell({ row }: { row: ProductType }) {
  const t = useT();
  const axes = row.variant_attributes
    .filter((entry) => entry.is_variant_selection)
    .map((entry) => entry.attribute.name);
  return (
    <span>{axes.length === 0 ? t(m.cells.singleVariant) : axes.join(t(m.cells.axesJoin))}</span>
  );
}

export function AttributesCell({ row }: { row: ProductType }) {
  const t = useT();
  return (
    <span className="num">
      {t(m.cells.attributes, {
        product: row.product_attributes.length,
        variant: row.variant_attributes.length,
      })}
    </span>
  );
}

export function ShippingCell({ row }: { row: ProductType }) {
  const t = useT();
  return (
    <span>
      {t(row.is_shipping_required ? m.cells.shippingRequired : m.cells.shippingNotRequired)}
    </span>
  );
}

export function TaxClassCell({ row }: { row: ProductType }) {
  const t = useT();
  return <span>{row.tax_class?.name ?? t(m.cells.storeDefault)}</span>;
}

/** The products list filtered by this type. */
export function productsHref(base: string, typeId: string): string {
  const filter = encodeFilter([{ field: 'product_type', op: 'eq', value: typeId }]);
  return `${base}/products${filter === undefined ? '' : `?filter=${filter}`}`;
}

export function ProductsCell({ row, context }: { row: ProductType; context: CellContext }) {
  const base = context.href.replace(/\/product-types\/[^/]+$/, '');
  const href = productsHref(base, row.id);
  return (
    <a
      className="num hover:underline"
      href={href}
      onClick={(event) => {
        event.preventDefault();
        context.onOpen(href);
      }}
    >
      {row.product_count}
    </a>
  );
}
