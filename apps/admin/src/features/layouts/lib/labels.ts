import type { LayoutTargets } from '@commerce/contracts';
import type { FieldSpec } from './draft';

type LabelMap = Readonly<Record<string, string>>;

/** `cta_primary` → `Cta primary`: the name of anything the developer gave no label. */
export function humanize(key: string): string {
  const words = key.replaceAll(/[_-]+/g, ' ').trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

const isMap = (value: unknown): value is LabelMap => typeof value === 'object' && value !== null;

/** Developer content (§8.1): the viewer's language, else English. */
export function textOf(label: unknown, language: string): string | undefined {
  return isMap(label) ? (label[language] ?? label['en']) : undefined;
}

export const labelText = (label: unknown, language: string, key: string): string =>
  textOf(label, language) ?? humanize(key);

/** The label of a link field is its `name`: `label` says whether the link has a text (§8.2). */
export const fieldLabel = (spec: FieldSpec, language: string, key: string): string =>
  textOf(spec.type === 'link' ? spec['name'] : undefined, language) ??
  labelText(spec['label'], language, key);

export type Template = LayoutTargets['clients'][number]['templates'][number];
