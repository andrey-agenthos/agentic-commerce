import type { LayoutTargets, StorefrontLayoutSummary } from '@commerce/contracts';
import type { Translate } from '../../../shared/i18n';
import { ENTITY_TYPES, type EntityRef, type EntityType } from './entities';
import { humanize, labelText } from './labels';
import { layoutsMessages as m } from './messages';

export type LayoutTarget = StorefrontLayoutSummary['target'];
type Client = LayoutTargets['clients'][number];

const isEntity = (type: string): type is EntityType =>
  (ENTITY_TYPES as readonly string[]).includes(type);

/** The entity of a per-entity target, whose name has to be looked up. */
export const targetRef = (target: LayoutTarget): EntityRef[] =>
  target.id !== null && isEntity(target.type) ? [{ type: target.type, id: target.id }] : [];

/** "Home page", "Landing: Campaign", "All products", "Category Shoes" (F27 §12.2). */
export function targetName(
  target: LayoutTarget,
  options: {
    t: Translate;
    language: string;
    client: Client | undefined;
    names: ReadonlyMap<string, string>;
  },
): string {
  const { t, language, client, names } = options;
  const { type, id, key } = target;
  if (type === 'home') return t(m.targets.home);
  if (type === 'custom') {
    const template = client?.templates.find((entry) => entry.custom_keys.includes(key ?? ''));
    if (!template) return humanize(key ?? '');
    const label = labelText(template.label, language, template.key);
    return template.custom_keys.length === 1
      ? label
      : t(m.targets.custom, { template: label, placement: humanize(key ?? '') });
  }
  if (id !== null) return t(m.targets.one[type], { name: names.get(id) ?? id });
  if (key !== null && (type === 'product' || type === 'page')) {
    return t(m.targets.group[type], { name: names.get(key) ?? key });
  }
  return t(m.targets.all[type]);
}
