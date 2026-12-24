import type { MessageDescriptor } from '../../../shared/i18n';
import { attributesMessages as m } from './messages';

/** Form field → its label, for conflicts and the error summary. */
export const FIELD_LABEL: Record<string, MessageDescriptor> = {
  name: m.fields.name,
  slug: m.fields.slug,
  description: m.fields.description,
  group_id: m.fields.group,
  external_reference: m.fields.externalReference,
  help_text: m.fields.helpText,
  placeholder: m.fields.placeholder,
  config: m.cards.validation,
  value_required: m.properties.required,
  visible_in_storefront: m.properties.visible,
  filterable_in_storefront: m.properties.filterable,
  badge_in_storefront: m.properties.badge,
  filterable_in_dashboard: m.properties.filterableDashboard,
  available_in_grid: m.properties.grid,
  is_unique: m.properties.unique,
  storefront_search_weight: m.fields.searchWeight,
  value_sort: m.fields.valueSort,
  metadata: m.metadata.public,
  private_metadata: m.metadata.private,
};
