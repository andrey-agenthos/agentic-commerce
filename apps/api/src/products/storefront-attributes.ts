import type { StorefrontAttributeSchema } from '@commerce/contracts';
import type { z } from 'zod';
import type { StorefrontAttribute } from './ports.js';

/** An attribute with its values as the storefront outputs show it (F06 §9.1). */
export const attributeView = (
  value: StorefrontAttribute,
): z.infer<typeof StorefrontAttributeSchema> => ({
  attribute: {
    slug: value.attribute.slug,
    name: value.attribute.name,
    input_type: value.attribute.inputType,
    group: value.attribute.group,
    ...(value.attribute.unit !== undefined ? { unit: value.attribute.unit } : {}),
    ...(value.attribute.helpText !== undefined ? { help_text: value.attribute.helpText } : {}),
    ...(value.attribute.isVariantSelection !== undefined
      ? {
          is_variant_selection: value.attribute.isVariantSelection,
          selection_display: value.attribute.selectionDisplay ?? null,
        }
      : {}),
    ...(value.attribute.required !== undefined ? { required: value.attribute.required } : {}),
    ...(value.attribute.keySpec !== undefined ? { key_spec: value.attribute.keySpec } : {}),
    ...(value.attribute.badge !== undefined ? { badge: value.attribute.badge } : {}),
  },
  values: value.values,
  ...(value.displayValue !== undefined ? { display_value: value.displayValue } : {}),
});
