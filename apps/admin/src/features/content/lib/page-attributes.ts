import type { Attribute, Page, PageType } from '@commerce/contracts';
import type { RendererAssignment } from '../../attributes';

export type PageText = {
  attribute: Attribute;
  plainText: string | null;
  richText: Record<string, unknown> | null;
};

/**
 * The texts a page holds in attributes that have a translation. A unique text or one with a pattern
 * is a code, the same in every language (F06 §5.13.5).
 */
export function translatableTexts(
  page: Page,
  assignments: readonly RendererAssignment[],
): PageText[] {
  return assignments.flatMap<PageText>(({ attribute }) => {
    const held = page.attributes.find((row) => row.attribute.id === attribute.id)?.values[0];
    if (!held) return [];
    const text = { attribute, plainText: null, richText: null };
    if (attribute.input_type === 'rich_text' && held.rich_text) {
      return [{ ...text, richText: held.rich_text as Record<string, unknown> }];
    }
    return attribute.input_type === 'plain_text' &&
      held.plain_text &&
      !attribute.is_unique &&
      !attribute.input_config['regex']
      ? [{ ...text, plainText: held.plain_text }]
      : [];
  });
}

/** What a content model assigns, in the form the attribute renderer takes (F06 §12.4). */
export function assignmentsOf(
  type: PageType | undefined,
  attributes: readonly Attribute[],
  groups: readonly { id: string; slug: string; name: string }[],
): RendererAssignment[] {
  const byId = new Map(attributes.map((attribute) => [attribute.id, attribute]));
  return (type?.attributes ?? []).flatMap((row) => {
    const attribute = byId.get(row.attribute_id);
    if (!attribute) return [];
    const group = groups.find((item) => item.id === row.attribute_group_id);
    return [
      {
        attribute,
        sort_order: row.sort,
        group: group ? { id: group.id, slug: group.slug, name: group.name } : null,
        required: row.is_required ?? attribute.value_required,
      },
    ];
  });
}
