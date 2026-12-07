import { forEachNode } from './document.js';
import type { Definitions, FieldSpec, LayoutDocument } from './types.js';
import { canonicalJson, isRecord, sha256 } from './util.js';

// F27 §8.2, §5.5, BR-F27-17: which values of a document can be translated, addressed by node id and
// field path (`heading`, `cta.label`, `items.<item_id>.question`), and the source hash that marks a
// translation outdated when the default-locale value changes.

export type TranslatablePath = { node_id: string; path: string };

/** One translatable value: where it is, its default-locale value and its field spec. */
export type TranslatableEntry = TranslatablePath & { value: unknown; spec: FieldSpec };

function fieldEntries(
  specs: Record<string, FieldSpec> | undefined,
  values: Record<string, unknown>,
): { path: string; value: unknown; spec: FieldSpec }[] {
  const out: { path: string; value: unknown; spec: FieldSpec }[] = [];
  for (const [key, spec] of Object.entries(specs ?? {})) {
    if (spec.type === 'list') {
      const item = isRecord(spec['item']) ? (spec['item'] as Record<string, FieldSpec>) : {};
      const items = Array.isArray(values[key]) ? (values[key] as unknown[]) : [];
      for (const entry of items) {
        if (!isRecord(entry) || typeof entry['id'] !== 'string') continue;
        for (const sub of fieldEntries(item, entry)) {
          out.push({ ...sub, path: `${key}.${entry['id']}.${sub.path}` });
        }
      }
      continue;
    }
    if (spec['translatable'] !== true) continue;
    if (spec.type === 'link') {
      const link = values[key];
      out.push({
        path: `${key}.label`,
        value: isRecord(link) ? link['label'] : undefined,
        spec: {
          type: 'text',
          max: typeof spec['label_max'] === 'number' ? spec['label_max'] : 64,
        },
      });
    } else {
      out.push({ path: key, value: values[key], spec });
    }
  }
  return out;
}

/** The translatable paths of one node's fields, given its values (list items have ids). */
export function fieldTranslatablePaths(
  specs: Record<string, FieldSpec> | undefined,
  values: Record<string, unknown>,
): string[] {
  return fieldEntries(specs, values).map((entry) => entry.path);
}

/** Every translatable value of a document, in document order. */
export function translatableEntries(doc: LayoutDocument, defs: Definitions): TranslatableEntry[] {
  const out: TranslatableEntry[] = [];
  forEachNode(doc, (node, info) => {
    const specs =
      info.kind === 'section' ? defs.sections[node.type]?.fields : defs.blocks[node.type]?.fields;
    for (const entry of fieldEntries(specs, node.fields)) out.push({ node_id: node.id, ...entry });
  });
  return out;
}

/** Every translatable path of a document, in document order. */
export function translatablePaths(doc: LayoutDocument, defs: Definitions): TranslatablePath[] {
  return translatableEntries(doc, defs).map(({ node_id, path }) => ({ node_id, path }));
}

/** The hash of a default-locale value; a translation whose hash differs is outdated (BR-F27-17). */
export function sourceHash(value: unknown): string {
  return sha256(canonicalJson(value ?? null));
}
