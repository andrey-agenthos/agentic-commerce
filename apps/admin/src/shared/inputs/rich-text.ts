import type { JSONContent } from '@tiptap/react';

export const EMPTY_DOC: JSONContent = { type: 'doc', content: [{ type: 'paragraph' }] };

/** Only these schemes can be linked (F25 12.11 "URL validation"). */
export function isAllowedLink(url: string): boolean {
  try {
    const parsed = new URL(url);
    return ['http:', 'https:', 'mailto:'].includes(parsed.protocol);
  } catch {
    return false;
  }
}

export function blockCount(doc: JSONContent | null): number {
  const blocks = doc?.content ?? [];
  // A lone empty paragraph is an empty document.
  if (blocks.length === 1 && blocks[0]?.type === 'paragraph' && !blocks[0].content) return 0;
  return blocks.length;
}

export function byteSize(doc: JSONContent | null): number {
  return doc === null ? 0 : new TextEncoder().encode(JSON.stringify(doc)).length;
}

function walk(node: JSONContent | undefined, visit: (node: JSONContent) => void) {
  if (!node) return;
  visit(node);
  for (const child of node.content ?? []) walk(child, visit);
}

/** Editor warnings that never block saving (F25 12.11): images without alt text. */
export function imagesWithoutAlt(doc: JSONContent | null): number {
  let count = 0;
  walk(doc ?? undefined, (node) => {
    if (node.type === 'image' && !(typeof node.attrs?.alt === 'string' && node.attrs.alt !== '')) {
      count += 1;
    }
  });
  return count;
}

/** Heading levels outside 2–4 (the page title owns level 1); the editor only offers 2–4, pasted documents may not. */
export function hasLevelOneHeading(doc: JSONContent | null): boolean {
  let found = false;
  walk(doc ?? undefined, (node) => {
    if (node.type === 'heading' && node.attrs?.level === 1) found = true;
  });
  return found;
}
