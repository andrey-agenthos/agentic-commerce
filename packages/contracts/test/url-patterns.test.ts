import { describe, expect, it } from 'vitest';
import { urlPatternRule } from '../src/index.js';

/** F21 BR-F21-53: which URL pattern changes one redirect rule can express. */
describe('urlPatternRule', () => {
  it('writes one rule when the old URL holds the values of the new one', () => {
    expect(urlPatternRule('/products/{slug}', '/p/{slug}')).toEqual({
      source: '/products/:slug',
      target: '/p/:slug',
    });
    expect(urlPatternRule('/c/{path}', '/kategorija/{path}')).toEqual({
      source: '/c/*',
      target: '/kategorija/$1',
    });
    expect(urlPatternRule('/p/{id}/{slug}', '/products/{slug}')).toEqual({
      source: '/p/:id/:slug',
      target: '/products/:slug',
    });
  });

  it('answers null when a value is missing or would not match cleanly', () => {
    expect(urlPatternRule('/products/{slug}', '/products/{slug}-{id}')).toBeNull();
    expect(urlPatternRule('/c/{slug}', '/c/{path}')).toBeNull();
    expect(urlPatternRule('/products/{slug}_x', '/p/{slug}')).toBeNull();
    // Rules ignore case, public ids do not.
    expect(urlPatternRule('/p/{id}', '/q/{id}')).toBeNull();
  });
});
