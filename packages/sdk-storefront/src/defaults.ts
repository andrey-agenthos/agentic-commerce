import type { ResolvedLayoutBlock, ResolvedLayoutSection } from '@commerce/contracts';
import type { DefinitionSet, FieldSpecs } from './define.js';

// BR-F27-41: when the API returns no layout, a template renders the `default` sections of its
// zones from code, in the response shape, so the same components render them.

function withDefaults(
  specs: FieldSpecs | undefined,
  given: Record<string, unknown> | undefined,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, spec] of Object.entries(specs ?? {})) {
    if ('default' in spec) out[key] = spec.default;
  }
  return { ...out, ...(given ?? {}) };
}

/** The code defaults of one zone of a template as resolved sections (ids `default-<n>`). */
export function zoneDefaults(
  definitions: DefinitionSet,
  template: string,
  zone: string,
): ResolvedLayoutSection[] {
  const found = definitions.templates[template]?.zones.find((entry) => entry.key === zone);
  return (found?.default ?? []).map((section, index) => {
    const definition = definitions.sections[section.type];
    const layout =
      section.layout ?? definition?.default_layout ?? Object.keys(definition?.layouts ?? {})[0];
    const option = layout === undefined ? undefined : definition?.layouts[layout];
    const slots: Record<string, ResolvedLayoutBlock> = {};
    for (const [slot, block] of Object.entries(section.slots ?? {})) {
      slots[slot] = {
        id: `default-${String(index)}-${slot}`,
        type: block.type,
        fields: withDefaults(definitions.blocks[block.type]?.fields, block.fields),
        available: true,
      };
    }
    return {
      id: `default-${String(index)}`,
      type: section.type,
      layout: layout ?? null,
      areas: option
        ? {
            desktop: [...option.areas.desktop],
            ...(option.areas.tablet ? { tablet: [...option.areas.tablet] } : {}),
            ...(option.areas.mobile ? { mobile: [...option.areas.mobile] } : {}),
          }
        : null,
      variant: section.variant ?? null,
      fields: withDefaults(definition?.fields, section.fields),
      slots,
    };
  });
}
