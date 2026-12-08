import { gridStyle, slotStyle, type SectionProps } from '@commerce/sdk-storefront/react';
import Link from 'next/link';
import type { ReactNode } from 'react';
import type { hero, productRow, promoStrip } from '../layouts/definitions';
import { ReferenceCard } from './blocks';

// Section components of the reference storefront: each lays its slots out with the layout
// option's grid areas (F27 §8.1) and renders only text from fields or catalog data.

function Slots({ slots }: { slots: Record<string, ReactNode> }) {
  return Object.entries(slots).map(([slot, node]) => (
    <div key={slot} style={slotStyle(slot)}>
      {node}
    </div>
  ));
}

export function Hero({ section, slots }: SectionProps<typeof hero>) {
  return (
    <section className="hero" data-variant={section.variant ?? undefined}>
      {section.fields.heading ? <h1>{section.fields.heading}</h1> : null}
      <div style={gridStyle(section.areas)}>
        <Slots slots={slots} />
      </div>
    </section>
  );
}

export function ProductRow({ section, slots }: SectionProps<typeof productRow>) {
  const products = section.fields.products.products;
  return (
    <section className="product-row">
      {section.fields.heading ? <h2>{section.fields.heading}</h2> : null}
      <ul>
        {products.map((product) => (
          <li key={product.id}>
            <ReferenceCard reference={product} />
          </li>
        ))}
      </ul>
      <Slots slots={slots} />
    </section>
  );
}

export function PromoStrip({ section, slots }: SectionProps<typeof promoStrip>) {
  const { message, link } = section.fields;
  return (
    <aside className="promo-strip" data-variant={section.variant ?? undefined}>
      <p>{message}</p>
      {link?.href ? <Link href={link.href}>{link.label}</Link> : null}
      <Slots slots={slots} />
    </aside>
  );
}
