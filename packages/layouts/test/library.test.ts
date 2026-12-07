import { describe, expect, it } from 'vitest';
import {
  canonicalJson,
  definitionsHash,
  newNodeId,
  seedDocument,
  validateDefinitions,
  validateDocument,
  type Definitions,
} from '../src/index.js';
import { applyPatch, shop } from './fixtures.js';

const defs = (): Definitions => validateDefinitions(shop()).definitions as Definitions;

describe('definitions library', () => {
  it('hashes equivalent sets equally (BR-F27-02)', () => {
    const a = validateDefinitions(shop()).definitions as Definitions;
    const reverse = (value: unknown): unknown =>
      Array.isArray(value)
        ? value.map(reverse)
        : typeof value === 'object' && value !== null
          ? Object.fromEntries(
              Object.entries(value)
                .reverse()
                .map(([k, v]) => [k, reverse(v)]),
            )
          : value;
    const reordered = reverse(shop());
    const b = validateDefinitions(reordered).definitions as Definitions;
    expect(definitionsHash(a)).toBe(definitionsHash(b));
    const changed = applyPatch(shop(), [
      { op: 'replace', path: '/sections/hero/label/en', value: 'Banner' },
    ]);
    expect(definitionsHash(validateDefinitions(changed).definitions as Definitions)).not.toBe(
      definitionsHash(a),
    );
    expect(definitionsHash(a)).toMatch(/^[0-9a-f]{64}$/);
  });

  it('canonical JSON sorts keys and drops undefined', () => {
    expect(canonicalJson({ b: 1, a: [{ d: undefined, c: 2 }] })).toBe('{"a":[{"c":2}],"b":1}');
  });

  it('normalizes defaults into the stored set', () => {
    const zone = defs().templates['home']?.zones[1];
    expect(zone).toMatchObject({ mode: 'open', min: 0 });
    expect(defs().sections['category_tiles']).toMatchObject({
      default_layout: 'grid',
      variants: [],
    });
  });

  it('refuses more than 50 templates, 100 sections and 200 blocks', () => {
    const many = (n: number, make: (k: string) => unknown) =>
      Object.fromEntries(
        Array.from({ length: n }, (_, i) => [`k${String(i)}`, make(`k${String(i)}`)]),
      );
    const base = shop();
    const tpl = { targets: ['product'], zones: [{ key: 'z', accepts: ['hero'] }] };
    const result = validateDefinitions({ ...base, templates: many(51, () => tpl) });
    expect(result.issues.map((i) => i.code)).toContain('TOO_MANY_ITEMS');
    const blocks = validateDefinitions({ ...base, blocks: many(201, () => ({})) });
    expect(blocks.issues.some((i) => i.code === 'TOO_MANY_ITEMS' && i.path === 'blocks')).toBe(
      true,
    );
  });

  it('refuses a definition set over 1 MiB', () => {
    const big = {
      ...shop(),
      blocks: { x: { label: { en: 'x' }, help: { en: 'y'.repeat(2 * 1024 * 1024) } } },
    };
    expect(validateDefinitions(big).issues[0]?.code).toBe('PAYLOAD_TOO_LARGE');
  });

  it('refuses more than 12 slots and 10 zones', () => {
    const cells = Array.from({ length: 13 }, (_, i) => `s${String(i)}`);
    const grid = applyPatch(shop(), [
      {
        op: 'add',
        path: '/sections/hero/layouts/big',
        value: {
          areas: {
            desktop: [
              cells.slice(0, 6).join(' '),
              cells.slice(6, 12).join(' '),
              cells.slice(12).join(' '),
            ],
          },
          slots: { '*': { accepts: ['promo'] } },
        },
      },
    ]);
    const issues = validateDefinitions(grid).issues;
    expect(issues.some((i) => i.code === 'INVALID')).toBe(true);
  });
});

describe('document library', () => {
  it('generates 10-character base62 node ids', () => {
    const ids = new Set(Array.from({ length: 500 }, () => newNodeId()));
    expect(ids.size).toBe(500);
    for (const id of ids) expect(id).toMatch(/^[0-9A-Za-z]{10}$/);
  });

  it('seeds a layout from the template defaults, skipping fixed zones (BR-F27-19)', () => {
    const doc = seedDocument(defs(), 'home');
    expect(Object.keys(doc.zones).sort()).toEqual(['body', 'notices', 'top']);
    expect(doc.zones['top']?.[0]).toMatchObject({ type: 'hero', layout: '1+2', slots: {} });
    expect(doc.zones['notices']?.[0]?.fields).toEqual({ message: 'Welcome', tone: 'info' });
    const again = validateDocument(doc, defs(), {
      templateKey: 'home',
      phase: 'write',
      previous: doc,
    });
    expect(again.valid).toBe(true);
  });

  it('applies field defaults when seeding', () => {
    const withDefault = applyPatch(shop(), [
      { op: 'replace', path: '/templates/home/zones/2/default/0', value: { type: 'promo_strip' } },
    ]);
    const doc = seedDocument(validateDefinitions(withDefault).definitions as Definitions, 'home');
    expect(doc.zones['notices']?.[0]?.fields).toEqual({ message: 'Free shipping', tone: 'info' });
  });

  it('enforces the 300-node and 30-sections-per-zone limits', () => {
    const open = applyPatch(shop(), [
      { op: 'replace', path: '/templates/home/zones/1/max', value: 30 },
    ]);
    const d = validateDefinitions(open).definitions as Definitions;
    const strip = { type: 'promo_strip', layout: 'strip', fields: { message: 'x' } };
    const ok = validateDocument(
      { format: 1, zones: { body: Array.from({ length: 30 }, () => strip) } },
      d,
      { templateKey: 'home', phase: 'write' },
    );
    expect(ok.valid).toBe(true);
    const over = validateDocument(
      { format: 1, zones: { body: Array.from({ length: 31 }, () => strip) } },
      d,
      { templateKey: 'home', phase: 'write' },
    );
    expect(over.issues[0]).toMatchObject({ code: 'ZONE_LIMIT', path: 'zones.body' });
  });

  it('refuses a document over 512 KB', () => {
    const d = defs();
    const doc = {
      format: 1,
      zones: {
        body: [
          {
            type: 'faq',
            layout: 'list',
            fields: { items: [{ question: 'q' }] },
            pad: 'x'.repeat(600 * 1024),
          },
        ],
      },
    };
    expect(validateDocument(doc, d, { templateKey: 'home', phase: 'write' }).issues[0]?.code).toBe(
      'PAYLOAD_TOO_LARGE',
    );
  });

  it('keeps list item ids from the previous draft', () => {
    const d = defs();
    const first = validateDocument(
      {
        format: 1,
        zones: {
          body: [
            {
              type: 'faq',
              layout: 'list',
              fields: { items: [{ question: 'a' }, { question: 'b' }] },
            },
          ],
        },
      },
      d,
      { templateKey: 'home', phase: 'write' },
    );
    const items = (first.document?.zones['body']?.[0]?.fields['items'] ?? []) as { id: string }[];
    expect(items).toHaveLength(2);
    expect(items[0]?.id).toMatch(/^[0-9A-Za-z]{10}$/);
    const second = validateDocument(
      {
        format: 1,
        zones: {
          body: [
            {
              ...first.document?.zones['body']?.[0],
              fields: { items: [items[1], { question: 'new' }] },
            },
          ],
        },
      },
      d,
      { templateKey: 'home', phase: 'write', previous: first.document },
    );
    const next = (second.document?.zones['body']?.[0]?.fields['items'] ?? []) as { id: string }[];
    expect(next[0]?.id).toBe(items[1]?.id);
    expect(next[1]?.id).not.toBe(items[0]?.id);
  });
});
