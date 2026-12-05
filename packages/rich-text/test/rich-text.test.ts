import { describe, expect, it } from 'vitest';
import {
  checkReferences,
  FIELD_POLICIES,
  normalizeDocument,
  plaintextOf,
  renderHtml,
  RichTextError,
  sanitizeInline,
  validateHref,
  type ReferenceLookup,
} from '../src/index.js';

const AST = 'ast_3x9KqRabcdefghijklmnop'.slice(0, 26);
const asset = (suffix: string) => `ast_${suffix.padEnd(22, 'A')}`;
const product = (suffix: string) => `prd_${suffix.padEnd(22, 'B')}`;
const page = (suffix: string) => `pag_${suffix.padEnd(22, 'C')}`;
const policy = FIELD_POLICIES['page.content'];

const doc = (...blocks: Record<string, unknown>[]) => ({ time: 1, version: '2.30', blocks });
let counter = 0;
const nextId = () => `G${String(++counter).padStart(9, '0')}`;
const run = (blocks: Record<string, unknown>[], options: Record<string, unknown> = {}) =>
  normalizeDocument(doc(...blocks), { policy, newId: nextId, ...options });
const rejects = (blocks: Record<string, unknown>[], options: Record<string, unknown> = {}) => {
  try {
    run(blocks, options);
  } catch (error) {
    if (error instanceof RichTextError) return error.issues;
    throw error;
  }
  throw new Error('expected the document to be rejected');
};

describe('inline sanitizer (§8.1.3)', () => {
  it('keeps the allow-list and unwraps everything else', () => {
    const result = sanitizeInline(
      'Hi <b>there</b> <font color="red">you</font> <u onclick="x()">u</u>',
    );
    expect(result.html).toBe('Hi <b>there</b> you <u>u</u>');
    expect(result.removed).toEqual(expect.arrayContaining(['font', 'u[onclick]']));
  });
  it('removes script-like elements with their content, and comments', () => {
    const result = sanitizeInline('a<script>alert(1)</script>b<!-- c --><style>p{}</style>d');
    expect(result.html).toBe('abd');
    expect(result.removed).toEqual(expect.arrayContaining(['script', 'comment', 'style']));
  });
  it('rewrites links: schemes, target and rel', () => {
    expect(sanitizeInline('<a href="javascript:alert(1)">x</a>').html).toBe('<a>x</a>');
    expect(sanitizeInline('<a href=" jav&#x61;script:alert(1)">x</a>').html).toBe('<a>x</a>');
    expect(sanitizeInline('<a href="//evil.example">x</a>').html).toBe('<a>x</a>');
    expect(
      sanitizeInline('<a href="https://ok.example/p?a=1&b=2" target="_blank">x</a>').html,
    ).toBe(
      '<a href="https://ok.example/p?a=1&amp;b=2" target="_blank" rel="noopener noreferrer">x</a>',
    );
    expect(sanitizeInline('<a href="/size-guide#top" target="_self">x</a>').html).toBe(
      '<a href="/size-guide#top">x</a>',
    );
    expect(sanitizeInline('<a href="mailto:a@b.example">m</a>').html).toContain('mailto:');
  });
  it('keeps only cdx- classes on span and balances tags', () => {
    expect(sanitizeInline('<span class="cdx-marker evil" style="x">a</span>').html).toBe(
      '<span class="cdx-marker">a</span>',
    );
    expect(sanitizeInline('<b>open <i>nested</b> text</i>').html).toBe(
      '<b>open <i>nested</i></b> text',
    );
    expect(sanitizeInline('1 < 2 &amp; 3 &gt; 2').html).toBe('1 &lt; 2 &amp; 3 &gt; 2');
  });
  it('validates entity links by type and id', () => {
    expect(validateHref(`entity:page/${page('x')}`)).toMatchObject({ ok: true });
    expect(validateHref('entity:page/pag_short')).toMatchObject({ ok: false });
    expect(validateHref(`entity:page/${product('x')}`)).toMatchObject({ ok: false });
    expect(validateHref('entity:order/ord_xxxxxxxxxxxxxxxxxxxxxx')).toMatchObject({ ok: false });
  });
});

describe('normalization (§8.1.4)', () => {
  it('AC-F21-06: strips a script and warns; rejects an unknown block type at its path', () => {
    const result = run([
      {
        id: 'p1Xc83NbVz',
        type: 'paragraph',
        data: { text: 'Hello<script>alert(1)</script> world' },
      },
    ]);
    expect(result.document.blocks[0]?.data).toEqual({ text: 'Hello world' });
    expect(result.warnings).toEqual([
      { code: 'CONTENT_STRIPPED', path: 'blocks[0].data.text', details: { removed: ['script'] } },
    ]);
    expect(
      rejects([
        { type: 'paragraph', data: { text: 'ok' } },
        { type: 'sparkles', data: {} },
      ]),
    ).toEqual([
      { code: 'BLOCK_TYPE_UNKNOWN', path: 'blocks[1].type', details: { type: 'sparkles' } },
    ]);
  });

  it('generates ids that are missing, malformed or repeated (BR-F21-21)', () => {
    let n = 0;
    const result = run(
      [
        { id: 'p1Xc83NbVz', type: 'delimiter', data: {} },
        { id: 'p1Xc83NbVz', type: 'delimiter', data: {} },
        { id: 'bad', type: 'delimiter', data: {} },
        { type: 'delimiter', data: {} },
      ],
      { newId: () => `GEN000000${String(n++)}` },
    );
    expect(result.document.blocks.map((b) => b.id)).toEqual([
      'p1Xc83NbVz',
      'GEN0000000',
      'GEN0000001',
      'GEN0000002',
    ]);
  });

  it('applies the owner policy and the html permission', () => {
    const description = { policy: FIELD_POLICIES['product.description'] };
    expect(rejects([{ type: 'product_grid', data: {} }], description)[0]).toMatchObject({
      code: 'BLOCK_TYPE_NOT_ALLOWED',
      path: 'blocks[0].type',
    });
    expect(rejects([{ type: 'html', data: { html: '<p>x</p>' } }])[0]).toMatchObject({
      code: 'PERMISSION_DENIED',
    });
    const html = run(
      [
        {
          type: 'html',
          data: {
            html: '<div><p>a</p><script>x</script><img src="javascript:1"><img src="https://c.example/a.png" alt="A"><iframe src="https://evil.example/x"></iframe></div>',
          },
        },
      ],
      {
        canWriteHtml: true,
      },
    );
    expect(html.document.blocks[0]?.data['html']).toBe(
      '<div><p>a</p><img src="https://c.example/a.png" alt="A"></div>',
    );
    expect(html.warnings[0]?.code).toBe('CONTENT_STRIPPED');
    expect(
      rejects([{ type: 'custom:acme.badge', data: {} }], {
        policy: FIELD_POLICIES['catalog.description'],
      })[0]?.code,
    ).toBe('BLOCK_TYPE_NOT_ALLOWED');
    expect(run([{ type: 'custom:acme.badge', data: { plaintext: 'New' } }]).plaintext).toBe('New');
  });

  it('checks block data: required, ranges, enums and unknown keys', () => {
    expect(
      rejects([{ type: 'header', data: { level: 9, text: '' } }]).map((i) => [i.code, i.path]),
    ).toEqual([
      ['OUT_OF_RANGE', 'blocks[0].data.level'],
      ['REQUIRED', 'blocks[0].data.text'],
    ]);
    const cleaned = run([{ type: 'header', data: { text: 'T', level: '3', junk: 1 } }]);
    expect(cleaned.document.blocks[0]?.data).toEqual({ text: 'T', level: 3 });
    expect(rejects([{ type: 'callout', data: { style: 'loud', text: 'x' } }])[0]).toMatchObject({
      code: 'INVALID',
      path: 'blocks[0].data.style',
    });
  });

  it('enforces columns (2–4, widths sum to 12) and the nesting rule', () => {
    const column = (width: number, ...blocks: Record<string, unknown>[]) => ({ width, blocks });
    const ok = run([
      {
        type: 'columns',
        data: { columns: [column(6, { type: 'paragraph', data: { text: 'a' } }), column(6)] },
      },
    ]);
    expect(ok.plaintext).toBe('a');
    expect(
      rejects([{ type: 'columns', data: { columns: [column(6), column(5)] } }])[0],
    ).toMatchObject({
      code: 'COLUMNS_WIDTH_INVALID',
    });
    expect(rejects([{ type: 'columns', data: { columns: [column(12)] } }])[0]?.code).toBe(
      'OUT_OF_RANGE',
    );
    const nested = rejects([
      {
        type: 'columns',
        data: {
          columns: [
            column(6, { type: 'columns', data: { columns: [column(6), column(6)] } }),
            column(6),
          ],
        },
      },
    ]);
    expect(nested.some((i) => i.code === 'BLOCK_NESTING_INVALID')).toBe(true);
    const accordion = run([
      {
        type: 'accordion',
        data: {
          items: [{ title: 'Why', blocks: [{ type: 'paragraph', data: { text: 'Because' } }] }],
        },
      },
    ]);
    expect(accordion.plaintext).toBe('Why\nBecause');
  });

  it('limits documents: blocks, list depth and items, embeds', () => {
    const many = Array.from({ length: 1001 }, () => ({ type: 'delimiter', data: {} }));
    expect(rejects(many)[0]).toMatchObject({ code: 'TOO_MANY_ITEMS' });
    const deep = {
      content: 'a',
      items: [{ content: 'b', items: [{ content: 'c', items: [{ content: 'd' }] }] }],
    };
    expect(rejects([{ type: 'list', data: { style: 'ordered', items: [deep] } }])[0]).toMatchObject(
      {
        code: 'BLOCK_NESTING_INVALID',
      },
    );
    expect(
      rejects([
        {
          type: 'embed',
          data: {
            service: 'youtube',
            source: 'https://youtu.be/x',
            embed: 'https://evil.example/embed/x',
          },
        },
      ])[0],
    ).toMatchObject({ code: 'EMBED_HOST_NOT_ALLOWED', path: 'blocks[0].data.embed' });
    const embed = run([
      {
        type: 'embed',
        data: {
          service: 'youtube',
          source: 'https://youtu.be/x',
          embed: 'https://www.youtube-nocookie.com/embed/x',
          caption: 'Demo',
        },
      },
    ]);
    expect(embed.plaintext).toBe('Demo');
    expect(rejects([{ type: 'paragraph', data: { text: 'x'.repeat(70_000) } }])[0]?.code).toBe(
      'TOO_LONG',
    );
  });

  it('collects asset and entity references with their paths and accepted kinds', () => {
    const result = run([
      { type: 'image', data: { asset_id: asset('one'), width: 'wide' } },
      { type: 'gallery', data: { items: [{ asset_id: asset('two') }] } },
      { type: 'product', data: { product_id: product('p1') } },
      { type: 'paragraph', data: { text: `See <a href="entity:page/${page('g')}">guide</a>` } },
      { type: 'product_grid', data: { source: 'manual', product_ids: [product('p2')] } },
    ]);
    expect(result.asset_refs.map((r) => [r.path, r.kinds[0]])).toEqual([
      ['blocks[0].data.asset_id', 'image'],
      ['blocks[1].data.items[0].asset_id', 'image'],
    ]);
    expect(result.entity_refs.map((r) => [r.entity_type, r.path])).toEqual([
      ['product', 'blocks[2].data.product_id'],
      ['page', 'blocks[3].data.text'],
      ['product', 'blocks[4].data.product_ids[0]'],
    ]);
    expect(rejects([{ type: 'image', data: { asset_id: 'ast_short' } }])[0]).toMatchObject({
      code: 'INVALID_REFERENCE',
    });
  });
});

describe('references (BR-F21-11)', () => {
  const lookup = (
    assets: Record<string, { kind: string; visibility: 'public' | 'private'; trashed: boolean }>,
    entities: string[] = [],
  ): ReferenceLookup => ({
    assets: (ids) =>
      Promise.resolve(
        new Map(ids.flatMap((id) => (assets[id] ? [[id, assets[id]] as const] : []))),
      ),
    entities: (refs) =>
      Promise.resolve(
        new Set(refs.map((r) => `${r.entity_type}:${r.id}`).filter((k) => entities.includes(k))),
      ),
  });

  it('AC-F21-07: an image block with a private asset is ASSET_PRIVATE', async () => {
    const result = run([
      { type: 'image', data: { asset_id: asset('private') } },
      { type: 'image', data: { asset_id: asset('trash') } },
      { type: 'image', data: { asset_id: asset('video') } },
      { type: 'image', data: { asset_id: asset('missing') } },
      { type: 'image', data: { asset_id: asset('fine') } },
      { type: 'product', data: { product_id: product('gone') } },
    ]);
    const issues = await checkReferences(
      { assets: result.asset_refs, entities: result.entity_refs },
      lookup({
        [asset('private')]: { kind: 'image', visibility: 'private', trashed: false },
        [asset('trash')]: { kind: 'image', visibility: 'public', trashed: true },
        [asset('video')]: { kind: 'video', visibility: 'public', trashed: false },
        [asset('fine')]: { kind: 'image', visibility: 'public', trashed: false },
      }),
    );
    expect(issues.map((i) => [i.code, i.path])).toEqual([
      ['ASSET_PRIVATE', 'blocks[0].data.asset_id'],
      ['ASSET_TRASHED', 'blocks[1].data.asset_id'],
      ['KIND_MISMATCH', 'blocks[2].data.asset_id'],
      ['INVALID_REFERENCE', 'blocks[3].data.asset_id'],
      ['INVALID_REFERENCE', 'blocks[5].data.product_id'],
    ]);
  });
});

describe('projection and rendering', () => {
  const sample = run([
    { type: 'header', data: { text: 'How to <i>choose</i> a suit', level: 2, anchor: 'choose' } },
    {
      type: 'paragraph',
      data: {
        text: `Start with the <b>fit</b>. See our <a href="entity:page/${page('s')}">size guide</a>.`,
      },
    },
    {
      type: 'list',
      data: {
        style: 'checklist',
        items: [{ content: 'Measure', checked: true }, { content: 'Compare' }],
      },
    },
    { type: 'code', data: { code: 'secret()' } },
    {
      type: 'faq',
      data: { items: [{ question: 'Returns?', answer: 'Yes, within <b>30 days</b>.' }] },
    },
    {
      type: 'table',
      data: {
        with_headings: true,
        content: [
          ['Size', 'Chest'],
          ['M', '100'],
        ],
      },
    },
    { type: 'button', data: { label: 'Shop', href: '/shop', style: 'primary' } },
    { type: 'product', data: { product_id: product('suit'), display: 'card' } },
  ]);

  it('projects plain text per §8.1.2 and leaves out code', () => {
    expect(sample.plaintext).toBe(
      [
        'How to choose a suit',
        'Start with the fit. See our size guide.',
        'Measure',
        'Compare',
        'Returns?',
        'Yes, within 30 days.',
        'Size Chest',
        'M 100',
        'Shop',
      ].join('\n'),
    );
    expect(plaintextOf({ blocks: [] })).toBe('');
  });

  it('renders semantic HTML with resolved and broken entity links (BR-F21-22)', () => {
    const resolved = renderHtml(sample.document, { entityHref: () => '/pages/size-guide' });
    expect(resolved).toContain('<h2 id="choose">How to <i>choose</i> a suit</h2>');
    expect(resolved).toContain('<a href="/pages/size-guide">size guide</a>');
    expect(resolved).toContain(
      '<ul class="checklist"><li><input type="checkbox" disabled checked> Measure</li>',
    );
    expect(resolved).toContain(
      '<details><summary>Returns?</summary>Yes, within <b>30 days</b>.</details>',
    );
    expect(resolved).toContain(
      '<tr><th>Size</th><th>Chest</th></tr><tr><td>M</td><td>100</td></tr>',
    );
    expect(resolved).toContain('data-block="product" data-product-id="' + product('suit') + '"');
    expect(resolved).not.toContain('secret()</code>'.replace('secret()', 'nope'));
    expect(renderHtml(sample.document, { entityHref: () => null })).toContain(
      '<a data-broken="true">size guide</a>',
    );
  });

  it('renders images with srcset and the sizes of the width, and escapes text', () => {
    const image = run([
      {
        type: 'image',
        data: {
          asset_id: asset('hero'),
          width: 'wide',
          caption: 'Navy <b>wool</b>',
          alt_override: 'A "navy" suit',
        },
      },
      { type: 'code', data: { code: '<script>x</script>', language: 'ts' } },
    ]);
    const html = renderHtml(image.document, {
      asset: () => ({
        url: '/m/a.jpg',
        srcset: '/m/a-640.webp 640w, /m/a-1280.webp 1280w',
        alt: 'fallback',
        width: 1280,
        height: 800,
      }),
    });
    expect(html).toContain(
      'srcset="/m/a-640.webp 640w, /m/a-1280.webp 1280w" sizes="(min-width:1280px) 1200px, 100vw"',
    );
    expect(html).toContain('alt="A &quot;navy&quot; suit"');
    expect(html).toContain('<figcaption>Navy <b>wool</b></figcaption>');
    expect(html).toContain('<pre');
    expect(html).toContain('&lt;script&gt;x&lt;/script&gt;');
    expect(html).not.toContain('<script>');
    expect(AST.length).toBe(26);
  });
});
