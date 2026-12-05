import { describe, expect, it } from 'vitest';
import { checkSlug, generateSlug, slugify } from '../src/slug.js';

describe('slugify', () => {
  it('transliterates Latin diacritics and Serbian Cyrillic', () => {
    expect(slugify('Čaršija Đurđevak d.o.o.')).toBe('carsija-djurdjevak-d-o-o');
    expect(slugify('Продавница Ђаци')).toBe('prodavnica-djaci');
    expect(slugify('  Acme -- Café!  ')).toBe('acme-cafe');
  });
});

describe('checkSlug', () => {
  it('applies format, length and reserved rules per kind', () => {
    expect(checkSlug('Bad Slug', 'organization')).toBe('format');
    expect(checkSlug('ab', 'organization')).toBe('length');
    expect(checkSlug('ab', 'store')).toBeUndefined();
    expect(checkSlug('x'.repeat(41), 'environment')).toBe('length');
    expect(checkSlug('admin', 'organization')).toBe('reserved');
    expect(checkSlug('sign-up', 'store')).toBe('reserved');
    expect(checkSlug('my-acme-shop', 'store', { brandNames: ['Acme'] })).toBe('reserved');
    expect(checkSlug('good-shop', 'store', { brandNames: ['Acme'] })).toBeUndefined();
  });
});

describe('generateSlug', () => {
  it('suffixes -2, -3 on collisions', async () => {
    const taken = new Set(['acme', 'acme-2']);
    expect(await generateSlug('Acme', 'organization', (s) => taken.has(s))).toBe('acme-3');
  });

  it('avoids reserved slugs and pads short or empty names', async () => {
    const no = () => false;
    expect(await generateSlug('Admin', 'organization', no)).toBe('admin-2');
    expect(await generateSlug('A', 'organization', no)).toBe('organization-a');
    expect(await generateSlug('!!!', 'store', no)).toBe('store');
  });

  it('truncates to the kind maximum and keeps the suffix inside it', async () => {
    const long = 'a'.repeat(60);
    const first = await generateSlug(long, 'environment', () => false);
    expect(first).toHaveLength(40);
    const second = await generateSlug(long, 'environment', (s) => s === first);
    expect(second).toHaveLength(40);
    expect(second.endsWith('-2')).toBe(true);
  });
});
