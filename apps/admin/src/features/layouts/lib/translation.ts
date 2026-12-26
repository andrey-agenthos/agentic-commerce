import type { LayoutAllowedActions } from '@commerce/contracts';
import {
  fieldsOf,
  nodesOf,
  type BlockNode,
  type FieldSpec,
  type LayoutDocument,
  type SectionNode,
} from './draft';
import { fieldLabel, labelText } from './labels';

/** One text to translate: where it is, its original value and how it is edited. */
export type TranslatableText = {
  path: string;
  label: string;
  spec: FieldSpec;
  original: unknown;
};
export type TranslatableNode = { id: string; title: string; texts: TranslatableText[] };

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null;

/** Finds the field of a translation path (`heading`, `cta.label`, `items.<item_id>.question`). */
function textAt(
  node: BlockNode | SectionNode,
  specs: Readonly<Record<string, FieldSpec>>,
  path: string,
  language: string,
): TranslatableText | null {
  const [key = '', ...rest] = path.split('.');
  const spec = specs[key];
  if (!spec) return null;
  const label = fieldLabel(spec, language, key);
  const value = node.fields[key];
  if (spec.type === 'list') {
    const items: unknown[] = Array.isArray(value) ? value : [];
    const index = items.findIndex((item) => isRecord(item) && item['id'] === rest[0]);
    const item = items[index];
    if (!isRecord(item)) return null;
    const inner = textAt(
      { id: node.id, type: node.type, fields: item },
      fieldsOf(isRecord(spec['item']) ? spec['item'] : {}),
      rest.slice(1).join('.'),
      language,
    );
    return inner && { ...inner, path, label: `${label} ${String(index + 1)}: ${inner.label}` };
  }
  if (spec.type === 'link') {
    return {
      path,
      label,
      spec: { type: 'text', max: spec['label_max'] ?? 64 },
      original: isRecord(value) ? value['label'] : undefined,
    };
  }
  return { path, label, spec, original: value };
}

/** The texts of a layout in document order, by section and block. */
export function translatableNodes(
  doc: LayoutDocument,
  allowed: LayoutAllowedActions,
  language: string,
): TranslatableNode[] {
  return Object.values(doc.zones)
    .flat()
    .flatMap((section) => {
      const actions = allowed.sections.find((entry) => entry.node_id === section.id);
      const sectionTitle = labelText(actions?.label, language, section.type);
      return nodesOf(section).map((node) => {
        const own = node.id === section.id;
        const block = allowed.block_types[node.type];
        const specs = fieldsOf(own ? actions?.fields : block?.fields);
        return {
          id: node.id,
          title: own
            ? sectionTitle
            : `${sectionTitle}: ${labelText(block?.label, language, node.type)}`,
          texts: allowed.translatable_paths
            .filter((entry) => entry.node_id === node.id)
            .map((entry) => textAt(node, specs, entry.path, language))
            .filter((text) => text !== null),
        };
      });
    })
    .filter((node) => node.texts.length > 0);
}
