import type { ResolvedLayout } from '@commerce/contracts';
import { checkDefinitions } from '@commerce/sdk-storefront/cli';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Zone } from '../src/components/zone';
import { definitions } from '../src/layouts/definitions';

// F27.7 AC-F27-20: the reference storefront renders its templates through <LayoutZone>; with no
// layout for home the zone defaults from code render, and `layouts check` passes.

const none = { layout: null, preview: false };

describe('reference storefront (AC-F27-20)', () => {
  it('renders the home zone defaults from code when no layout exists', () => {
    const top = renderToStaticMarkup(<Zone page={none} template="home" zone="top" />);
    expect(top).toContain('Welcome to the store');
    expect(top).toContain('grid-template-areas:&quot;a&quot;');
    const body = renderToStaticMarkup(<Zone page={none} template="home" zone="body" />);
    expect(body).toContain('Free shipping on every order');
  });

  it('renders nothing for a zone without defaults', () => {
    expect(renderToStaticMarkup(<Zone page={none} template="product" zone="below_details" />)).toBe(
      '',
    );
  });

  it('passes `layouts check` (local validation)', async () => {
    const result = await checkDefinitions(definitions);
    expect(result.messages).toEqual([]);
    expect(result.ok).toBe(true);
  });

  it('renders a published layout of the cart drawer and annotates it in draft mode', () => {
    const product = {
      type: 'product' as const,
      id: 'prd_1',
      slug: 'linen-shirt',
      available: true,
      href: '/product/linen-shirt',
    };
    const layout: ResolvedLayout = {
      id: 'lay_1',
      template: 'cart_drawer',
      version: 1,
      zones: {
        upsell: [
          {
            id: 'rowAAAAAAA',
            type: 'product_row',
            layout: 'row',
            areas: { desktop: ['a'] },
            variant: null,
            fields: {
              heading: 'Pairs well with',
              products: { source: 'manual', sort: null, products: [product] },
            },
            slots: {},
          },
        ],
      },
    } as unknown as ResolvedLayout;
    const html = renderToStaticMarkup(
      <Zone page={{ layout, preview: true }} template="cart_drawer" zone="upsell" />,
    );
    expect(html).toContain('Pairs well with');
    expect(html).toContain('href="/product/linen-shirt"');
    expect(html).toContain('data-lay-node="rowAAAAAAA"');
    expect(html).toContain('data-lay-zone="upsell"');
  });
});
