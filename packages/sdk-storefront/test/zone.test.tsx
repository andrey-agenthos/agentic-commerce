// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, expectTypeOf, it, vi } from 'vitest';
import {
  createLayoutRegistry,
  gridStyle,
  LayoutZone,
  slotStyle,
  type BlockProps,
  type SectionProps,
} from '../src/react/index.js';
import { definitions, layout } from './fixture.js';
import type { hero, promo, strip } from './fixture.js';

// F27.7: AC-F27-17 (unknown types skipped, a throwing section isolated), AC-F27-18 (preview
// annotations only in draft mode), BR-F27-41 (code defaults) and typed props.

function Hero({ section, slots }: SectionProps<typeof hero>) {
  return (
    <section data-testid={`hero-${section.id}`} style={gridStyle(section.areas)}>
      <h1>{section.fields.heading}</h1>
      {Object.entries(slots).map(([key, node]) => (
        <div key={key} style={slotStyle(key)}>
          {node}
        </div>
      ))}
    </section>
  );
}

function Strip({ section }: SectionProps<typeof strip>) {
  if (section.fields.message === 'boom') throw new Error('section failed');
  return <p data-testid={`strip-${section.id}`}>{section.fields.message}</p>;
}

function Promo({ block }: BlockProps<typeof promo>) {
  return <strong data-testid={`promo-${block.id}`}>{block.fields.headline}</strong>;
}

const registry = createLayoutRegistry({
  sections: { hero: Hero, strip: Strip },
  blocks: { promo: Promo },
});

afterEach(() => {
  cleanup();
});

describe('<LayoutZone> (BR-F27-40)', () => {
  it('skips unknown section and block types and isolates a throwing section (AC-F27-17)', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const top = render(<LayoutZone layout={layout} zone="top" registry={registry} />);
    expect(top.getByText('Winter sale')).toBeTruthy();
    expect(top.getByTestId('promo-promoAAAAA').textContent).toBe('Up to 40%');
    expect(top.container.innerHTML).not.toContain('gift_card');

    const body = render(<LayoutZone layout={layout} zone="body" registry={registry} />);
    expect(body.queryByTestId('strip-brokenAAAA')).toBeNull();
    expect(body.getByTestId('strip-stripAAAAA').textContent).toBe('Free returns');
    expect(warn.mock.calls.map((call) => String(call[0])).join('\n')).toMatch(
      /carousel[\s\S]*has no component|gift_card[\s\S]*has no component/,
    );
    warn.mockRestore();
    error.mockRestore();
  });

  it('annotates node roots in preview mode only (AC-F27-18)', () => {
    const preview = renderToStaticMarkup(
      <LayoutZone layout={layout} zone="top" registry={registry} preview />,
    );
    expect(preview).toContain('data-lay-node="heroAAAAAA"');
    expect(preview).toContain('data-lay-type="hero"');
    expect(preview).toContain('data-lay-zone="top"');
    expect(preview).toContain('data-lay-node="promoAAAAA"');
    const production = renderToStaticMarkup(
      <LayoutZone layout={layout} zone="top" registry={registry} />,
    );
    expect(production).not.toContain('data-lay-');
  });

  it('renders the template defaults from code when there is no layout (BR-F27-41)', () => {
    const html = renderToStaticMarkup(
      <LayoutZone
        layout={null}
        zone="top"
        registry={registry}
        definitions={definitions}
        template="home"
      />,
    );
    expect(html).toContain('Welcome');
    expect(html).toContain('Hi');
    expect(html).toContain('grid-template-areas:&quot;a b&quot; &quot;a c&quot;');
    const empty = renderToStaticMarkup(
      <LayoutZone
        layout={null}
        zone="body"
        registry={registry}
        definitions={definitions}
        template="home"
        fallback={<em>code</em>}
      />,
    );
    expect(empty).toBe('<em>code</em>');
  });

  it('types the fields of components from their definitions', () => {
    expectTypeOf<SectionProps<typeof hero>['section']['fields']['heading']>().toEqualTypeOf<
      string | undefined
    >();
    expectTypeOf<BlockProps<typeof promo>['block']['fields']['headline']>().toEqualTypeOf<string>();
    expectTypeOf<BlockProps<typeof promo>['block']['fields']['tone']>().toEqualTypeOf<
      'info' | 'sale' | undefined
    >();
  });
});
