import { describe, expect, it } from 'vitest';
import {
  markdownInline,
  markdownToBlocks,
  normalizeDocument,
  FIELD_POLICIES,
} from '../src/index.js';

const ASSET = 'ast_0123456789abcdefghijkl';

describe('markdown outline (F21.15 content_draft_page)', () => {
  it('turns inline markdown into the stored inline HTML', () => {
    expect(markdownInline('**Free** *fast* `code` [shipping](/dostava) <script>')).toBe(
      '<b>Free</b> <i>fast</i> <code>code</code> <a href="/dostava">shipping</a> &lt;script&gt;',
    );
  });

  it('reads headings, paragraphs, lists, quotes, delimiters and images', () => {
    const doc = markdownToBlocks(
      [
        '# Shipping',
        '',
        'We ship',
        'every day.',
        '',
        '- Sarajevo',
        '  - same day',
        '- Banja Luka',
        '',
        '1. Order',
        '2. Pay',
        '',
        '> Fast and free',
        '',
        '---',
        `![Truck](${ASSET})`,
      ].join('\n'),
    );
    expect(doc.blocks).toEqual([
      { type: 'header', data: { text: 'Shipping', level: 2 } },
      { type: 'paragraph', data: { text: 'We ship every day.' } },
      {
        type: 'list',
        data: {
          style: 'unordered',
          items: [
            { content: 'Sarajevo', items: [{ content: 'same day', items: [] }] },
            { content: 'Banja Luka', items: [] },
          ],
        },
      },
      {
        type: 'list',
        data: {
          style: 'ordered',
          items: [
            { content: 'Order', items: [] },
            { content: 'Pay', items: [] },
          ],
        },
      },
      { type: 'quote', data: { text: 'Fast and free' } },
      { type: 'delimiter', data: {} },
      { type: 'image', data: { asset_id: ASSET, alt_override: 'Truck' } },
    ]);
    // The block model accepts the result.
    const normalized = normalizeDocument(doc, { policy: FIELD_POLICIES['page.content'] });
    expect(normalized.document.blocks).toHaveLength(7);
    expect(normalized.asset_refs.map((ref) => ref.asset_id)).toEqual([ASSET]);
  });
});
