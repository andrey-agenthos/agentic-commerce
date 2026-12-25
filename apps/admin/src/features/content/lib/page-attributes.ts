import type { Attribute, PageType } from '@commerce/contracts';
import type { RendererAssignment } from '../../attributes';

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
