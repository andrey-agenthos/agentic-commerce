import type { BlockNode, LayoutDocument, SectionNode } from './types.js';
import { canonicalJson, deepEqual } from './util.js';

export type ChangeClass = 'none' | 'content' | 'structure';

/** Everything about a zone's sections that is structure (§3): which nodes, order, types, layout, variant, slot occupancy. */
export function zoneStructure(sections: readonly SectionNode[] | undefined): string {
  return canonicalJson(
    (sections ?? []).map((section) => ({
      id: section.id,
      type: section.type,
      layout: section.layout,
      variant: section.variant ?? null,
      slots: Object.fromEntries(
        Object.entries(section.slots).map(([slot, block]) => [
          slot,
          { id: block.id, type: block.type },
        ]),
      ),
      unplaced: (section.unplaced ?? []).map((block: BlockNode) => ({
        id: block.id,
        type: block.type,
      })),
    })),
  );
}

/** The zones whose structure differs between two drafts. */
export function structureChangedZones(oldDoc: LayoutDocument, newDoc: LayoutDocument): string[] {
  const zones = new Set([...Object.keys(oldDoc.zones), ...Object.keys(newDoc.zones)]);
  return [...zones]
    .filter((zone) => zoneStructure(oldDoc.zones[zone]) !== zoneStructure(newDoc.zones[zone]))
    .sort();
}

/**
 * §8.5: both documents are default-locale drafts with ids already assigned (`validateDocument`
 * returns them so). Structure beats content; equal documents are `none`. Translation writes are
 * content and never reach this function.
 */
export function classifyChange(oldDoc: LayoutDocument, newDoc: LayoutDocument): ChangeClass {
  if (structureChangedZones(oldDoc, newDoc).length > 0) return 'structure';
  return deepEqual(oldDoc, newDoc) ? 'none' : 'content';
}
