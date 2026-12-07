import { forEachNode } from './document.js';
import type { Definitions, FieldSpec, LayoutDocument } from './types.js';
import { isRecord } from './util.js';

// F27 §8.2, BR-F27-17: which values of a document can be translated, addressed by node id and
// field path (`heading`, `cta.label`, `items.<item_id>.question`).

export type TranslatablePath = { node_id: string; path: string };

/** The translatable paths of one node's fields, given its values (list items have ids). */
export function fieldTranslatablePaths(
  specs: Record<string, FieldSpec> | undefined,
  values: Record<string, unknown>,
): string[] {
  const paths: string[] = [];
  for (const [key, spec] of Object.entries(specs ?? {})) {
    if (spec.type === 'list') {
      const item = isRecord(spec['item']) ? (spec['item'] as Record<string, FieldSpec>) : {};
      const items = Array.isArray(values[key]) ? (values[key] as unknown[]) : [];
      for (const entry of items) {
        if (!isRecord(entry) || typeof entry['id'] !== 'string') continue;
        for (const sub of fieldTranslatablePaths(item, entry)) {
          paths.push(`${key}.${entry['id']}.${sub}`);
        }
      }
      continue;
    }
    if (spec['translatable'] !== true) continue;
    paths.push(spec.type === 'link' ? `${key}.label` : key);
  }
  return paths;
}

/** Every translatable path of a document, in document order. */
export function translatablePaths(doc: LayoutDocument, defs: Definitions): TranslatablePath[] {
  const out: TranslatablePath[] = [];
  forEachNode(doc, (node, info) => {
    const specs =
      info.kind === 'section' ? defs.sections[node.type]?.fields : defs.blocks[node.type]?.fields;
    for (const path of fieldTranslatablePaths(specs, node.fields)) {
      out.push({ node_id: node.id, path });
    }
  });
  return out;
}
