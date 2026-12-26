import type { LayoutAllowedActions } from '@commerce/contracts';
import {
  LIMITS,
  translatablePaths,
  type Definitions,
  type LayoutDocument,
  type LayoutOptionDefinition,
  type SectionNode,
} from '@commerce/layouts';

// F27 §9.1 `storefront_layout.allowed_actions`, §9.3: the choices the caller may make, so agents
// never guess at keys. Structure choices are left out without `layouts:structure`; deprecated
// types and options are never offered for new use (BR-F27-06).

export type Capabilities = {
  write: boolean;
  structure: boolean;
  publish: boolean;
  delete: boolean;
};

function areaNamesOf(rows: readonly string[]): string[] {
  const names: string[] = [];
  for (const row of rows) {
    for (const cell of row.trim().split(/\s+/)) {
      if (!cell.startsWith('.') && !names.includes(cell)) names.push(cell);
    }
  }
  return names;
}

/** An ASCII drawing of the `desktop` areas for chat display: one bordered cell per grid cell. */
export function thumbnail(option: LayoutOptionDefinition): string {
  const grid = option.areas.desktop.map((row) => row.trim().split(/\s+/));
  const width = Math.max(1, ...grid.flat().map((cell) => cell.length));
  const pad = (cell: string) => cell.padEnd(width, ' ');
  const columns = grid[0]?.length ?? 0;
  const border = `+${Array.from({ length: columns }, () => '-'.repeat(width + 2)).join('+')}+`;
  const lines = [border];
  for (const row of grid) {
    lines.push(`| ${row.map(pad).join(' | ')} |`);
    lines.push(border);
  }
  return lines.join('\n');
}

export function allowedActions(input: {
  layoutId: string;
  version: number;
  templateKey: string;
  document: LayoutDocument;
  definitions: Definitions;
  can: Capabilities;
  nodeId?: string | undefined;
}): LayoutAllowedActions {
  const { definitions: defs, document: doc, can } = input;
  const template = defs.templates[input.templateKey];
  const zones: LayoutAllowedActions['zones'] = [];
  const sections: LayoutAllowedActions['sections'] = [];
  const blockTypes = new Set<string>();
  const structure = can.write && can.structure;

  for (const zone of template?.zones ?? []) {
    const mode = zone.mode ?? 'open';
    const list = doc.zones[zone.key] ?? [];
    const max = Math.min(zone.max ?? LIMITS.sectionsPerZone, LIMITS.sectionsPerZone);
    const open = structure && mode === 'open';
    zones.push({
      key: zone.key,
      mode,
      ...(zone.label ? { label: zone.label } : {}),
      count: list.length,
      min: zone.min ?? 0,
      max: mode === 'fixed' ? 0 : max,
      can_add:
        open && list.length < max
          ? (zone.accepts ?? [])
              .filter((type) => defs.sections[type] && defs.sections[type].deprecated !== true)
              .map((type) => {
                const label = defs.sections[type]?.label;
                return { type, ...(label ? { label } : {}) };
              })
          : [],
    });
    if (mode === 'fixed') continue;
    list.forEach((section: SectionNode, position) => {
      const inSection =
        input.nodeId === undefined ||
        section.id === input.nodeId ||
        Object.values(section.slots).some((block) => block.id === input.nodeId) ||
        (section.unplaced ?? []).some((block) => block.id === input.nodeId);
      if (!inSection) return;
      const definition = defs.sections[section.type];
      const option = definition?.layouts[section.layout];
      const options = structure
        ? Object.entries(definition?.layouts ?? {})
            .filter(([key, candidate]) => candidate.deprecated !== true || key === section.layout)
            .map(([key, candidate]) => ({
              key,
              ...(candidate.label ? { label: candidate.label } : {}),
              areas: candidate.areas,
              thumbnail: thumbnail(candidate),
            }))
        : [];
      const slots: LayoutAllowedActions['sections'][number]['slots'] = [];
      for (const key of option ? areaNamesOf(option.areas.desktop) : []) {
        const slot = option?.slots[key] ?? option?.slots['*'];
        const block = section.slots[key];
        if (block) blockTypes.add(block.type);
        const accepts = structure
          ? (slot?.accepts ?? []).filter(
              (type) =>
                defs.blocks[type] &&
                (defs.blocks[type].deprecated !== true || block?.type === type),
            )
          : [];
        accepts.forEach((type) => blockTypes.add(type));
        slots.push({
          key,
          required: slot?.required === true,
          block: block
            ? {
                node_id: block.id,
                type: block.type,
                deprecated: defs.blocks[block.type]?.deprecated === true,
              }
            : null,
          accepts,
        });
      }
      for (const block of section.unplaced ?? []) blockTypes.add(block.type);
      sections.push({
        node_id: section.id,
        zone: zone.key,
        position,
        type: section.type,
        ...(definition?.label ? { label: definition.label } : {}),
        ...(definition?.help ? { help: definition.help } : {}),
        layout: section.layout,
        variant: section.variant ?? null,
        deprecated: definition?.deprecated === true,
        fields: definition?.fields ?? {},
        layout_options: options,
        variants: structure ? (definition?.variants ?? []) : [],
        can_move: open,
        can_remove: open,
        slots,
        unplaced: (section.unplaced ?? []).map((block) => ({
          node_id: block.id,
          type: block.type,
        })),
      });
    });
  }

  const block_types: LayoutAllowedActions['block_types'] = {};
  for (const type of [...blockTypes].sort()) {
    const definition = defs.blocks[type];
    if (!definition) continue;
    block_types[type] = {
      ...(definition.label ? { label: definition.label } : {}),
      ...(definition.help ? { help: definition.help } : {}),
      fields: definition.fields ?? {},
      deprecated: definition.deprecated === true,
    };
  }
  const nodes = new Set<string>();
  for (const section of sections) {
    nodes.add(section.node_id);
    for (const slot of section.slots) if (slot.block) nodes.add(slot.block.node_id);
    for (const block of section.unplaced) nodes.add(block.node_id);
  }
  return {
    layout_id: input.layoutId,
    version: input.version,
    can,
    zones,
    sections,
    block_types,
    translatable_paths: translatablePaths(doc, defs).filter((entry) => nodes.has(entry.node_id)),
    outdated_translations: [],
  };
}
