import Builder from 'fast-xml-builder';
import { XMLParser } from 'fast-xml-parser';
import { SyntaxValidator } from 'fast-xml-validator';
import { MediaProcessingError } from './errors.js';

export const MAX_SVG_BYTES = 5 * 1024 * 1024;

const DROPPED_ELEMENTS: ReadonlySet<string> = new Set([
  'script',
  'foreignobject',
  'iframe',
  'object',
  'embed',
  'handler',
  'listener',
  'audio',
  'video',
  'canvas',
]);
const LINK_ATTRIBUTES: ReadonlySet<string> = new Set(['href', 'xlink:href', 'src']);
const SAFE_DATA_URI = /^data:image\/(png|jpe?g|gif|webp|avif);/i;

type Node = Record<string, unknown>;

function safeStyle(value: string): string {
  return value
    .replace(/@import[^;]*;?/gi, '')
    .replace(/expression\s*\([^)]*\)/gi, 'none')
    .replace(/url\(\s*(?!['"]?\s*#)[^)]*\)/gi, 'none')
    .replace(/javascript\s*:/gi, '');
}

function cleanAttributes(node: Node, removed: string[]): void {
  for (const key of Object.keys(node)) {
    if (!key.startsWith('@_')) continue;
    const name = key.slice(2).toLowerCase();
    const raw = node[key];
    const value = typeof raw === 'string' ? raw : String(raw);
    let drop = false;
    if (name.startsWith('on') || name === 'xml:base') drop = true;
    else if (LINK_ATTRIBUTES.has(name)) {
      const target = value.trim();
      drop = !(target.startsWith('#') || SAFE_DATA_URI.test(target));
    } else if (/javascript\s*:/i.test(value) || /^\s*data:text\/html/i.test(value)) drop = true;
    if (drop) {
      Reflect.deleteProperty(node, key);
      removed.push(`@${name}`);
    } else if (name === 'style') {
      node[key] = safeStyle(value);
    }
  }
}

/** The element name of a preserveOrder node: its one key that is not an attribute bag or text. */
function elementName(node: Node): string | undefined {
  return Object.keys(node).find(
    (key) => key !== ':@' && key !== '#text' && key !== '#comment' && key !== '#cdata',
  );
}

function walk(nodes: Node[], removed: string[]): Node[] {
  const kept: Node[] = [];
  for (const node of nodes) {
    const name = elementName(node);
    if (name === undefined) {
      if ('#comment' in node) continue;
      kept.push(node);
      continue;
    }
    const lower = name.toLowerCase();
    const attributes = (node[':@'] ?? {}) as Node;
    const animatesLink =
      (lower === 'set' || lower.startsWith('animate')) &&
      /href/i.test((attributes['@_attributeName'] as string | undefined) ?? '');
    if (DROPPED_ELEMENTS.has(lower) || animatesLink) {
      removed.push(`<${lower}>`);
      continue;
    }
    cleanAttributes(attributes, removed);
    const children = node[name];
    if (Array.isArray(children)) {
      node[name] = walk(children as Node[], removed);
      if (lower === 'style') {
        node[name] = (node[name] as Node[]).map((child) =>
          typeof child['#text'] === 'string' ? { '#text': safeStyle(child['#text']) } : child,
        );
      }
    }
    kept.push(node);
  }
  return kept;
}

/**
 * §8.2.1: parses the SVG and removes what can run or fetch: `<script>`, `<foreignObject>`, event
 * attributes, external references (only `#fragment` and raster `data:image/*` stay; an embedded
 * `data:image/svg+xml` is dropped), DOCTYPE and entity declarations. Throws `SVG_INVALID` for XML
 * that does not parse or whose root is not `<svg>`, `SVG_TOO_LARGE` above 5 MB.
 */
export function sanitizeSvg(input: string): { svg: string; removed: string[] } {
  if (Buffer.byteLength(input) > MAX_SVG_BYTES) {
    throw new MediaProcessingError('SVG_TOO_LARGE', 'The SVG is larger than 5 MB.');
  }
  const removed: string[] = [];
  let text = input.replace(/^\uFEFF/, '');
  const withoutDoctype = text.replace(/<!DOCTYPE[^>[]*(\[[\s\S]*?\])?\s*>/gi, '');
  if (withoutDoctype !== text) removed.push('<!DOCTYPE>');
  text = withoutDoctype.replace(/<!ENTITY[^>]*>/gi, () => {
    removed.push('<!ENTITY>');
    return '';
  });
  const options = {
    preserveOrder: true,
    ignoreAttributes: false,
    attributeNamePrefix: '@_',
    processEntities: false,
    commentPropName: '#comment',
    cdataPropName: '#cdata',
    trimValues: false,
    allowBooleanAttributes: false,
  } as const;
  try {
    SyntaxValidator.validate(text);
  } catch (error) {
    throw new MediaProcessingError(
      'SVG_INVALID',
      error instanceof Error ? error.message : 'Not valid XML.',
    );
  }
  let tree: Node[];
  try {
    tree = new XMLParser(options).parse(text) as Node[];
  } catch (error) {
    throw new MediaProcessingError(
      'SVG_INVALID',
      error instanceof Error ? error.message : 'Not valid XML.',
    );
  }
  const elements = tree.filter(
    (node) => elementName(node) !== undefined && !String(elementName(node)).startsWith('?'),
  );
  if (elements.length !== 1 || String(elementName(elements[0] as Node)).toLowerCase() !== 'svg') {
    throw new MediaProcessingError('SVG_INVALID', 'The root element is not <svg>.');
  }
  const cleaned = walk(tree, removed);
  const svg = new Builder(options).build(cleaned);
  return { svg, removed };
}
