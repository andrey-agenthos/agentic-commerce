import { areaNames, parseAreas } from './definitions.js';
import type {
  BlockDefinition,
  BlockNode,
  Definitions,
  FieldSpec,
  LayoutDocument,
  LayoutOptionDefinition,
  SectionDefinition,
  SectionNode,
  TargetType,
  TemplateDefinition,
  ZoneDefinition,
} from './types.js';
import { canonicalJson, deepEqual, isRecord } from './util.js';

// F27 §8.6: the compatibility check of a push. Pure: the caller supplies what the layouts use.

export type LayoutUsage = {
  layout_id: string;
  target: { type: TargetType; id?: string | null; key?: string | null };
  channel_id: string | null;
  template_key: string;
  /** The default-locale draft and the current published document ("uses" means either). */
  documents: { state: 'draft' | 'published'; document: LayoutDocument }[];
  /** Translated values, for `translatable` true → false. */
  translated?: { node_id: string; path: string }[];
};

export type ChangeClassification = 'non_breaking' | 'warning' | 'breaking';
export type CompatibilityChange = { kind: string; path: string; class: ChangeClassification };
export type Reason = {
  code: string;
  path: string;
  message_key: string;
  params: Record<string, unknown>;
};
export type AffectedLayout = {
  layout_id: string;
  target: LayoutUsage['target'];
  channel_id: string | null;
  reasons: Reason[];
};
export type CompatibilityReport = {
  changes: CompatibilityChange[];
  affected: AffectedLayout[];
  counts: {
    changes: number;
    non_breaking: number;
    warnings: number;
    breaking: number;
    affected_layouts: number;
  };
};

type SectionHit = {
  layout: LayoutUsage;
  state: string;
  zone: string;
  node: SectionNode;
  path: string;
};
type BlockHit = {
  layout: LayoutUsage;
  state: string;
  section: SectionNode;
  /** null when the block is unplaced */
  slot: string | null;
  node: BlockNode;
  path: string;
};

const MAX_REASONS = 100;

function index(layouts: readonly LayoutUsage[]) {
  const sections: SectionHit[] = [];
  const blocks: BlockHit[] = [];
  for (const layout of layouts) {
    for (const { state, document } of layout.documents) {
      for (const [zone, list] of Object.entries(document.zones)) {
        list.forEach((node, i) => {
          const path = `zones.${zone}[${String(i)}]`;
          sections.push({ layout, state, zone, node, path });
          for (const [slot, block] of Object.entries(node.slots)) {
            blocks.push({
              layout,
              state,
              section: node,
              slot,
              node: block,
              path: `${path}.slots.${slot}`,
            });
          }
          (node.unplaced ?? []).forEach((block, j) => {
            blocks.push({
              layout,
              state,
              section: node,
              slot: null,
              node: block,
              path: `${path}.unplaced[${String(j)}]`,
            });
          });
        });
      }
    }
  }
  return { sections, blocks };
}

function areasOf(option: LayoutOptionDefinition): string[] {
  const grid = parseAreas(option.areas.desktop);
  return (grid ? areaNames(grid) : null) ?? [];
}
const slotOf = (option: LayoutOptionDefinition, area: string) =>
  option.slots[area] ?? option.slots['*'];

const valuesAt = (value: unknown, parts: string[]): unknown[] => {
  if (parts.length === 0) return value === undefined || value === null ? [] : [value];
  if (Array.isArray(value)) return value.flatMap((entry) => valuesAt(entry, parts));
  if (!isRecord(value)) return [];
  return valuesAt(value[parts[0] as string], parts.slice(1));
};

const asList = (value: unknown): unknown[] =>
  Array.isArray(value) ? value : value === undefined ? [] : [value];
const removedFrom = (before: unknown, after: unknown): string[] => {
  const kept = new Set(asList(after).map(String));
  return asList(before)
    .map(String)
    .filter((entry) => !kept.has(entry));
};

/** Compares the active definitions with a pushed set (`before` null = the first push). */
export function checkCompatibility(
  before: Definitions | null,
  after: Definitions,
  layouts: readonly LayoutUsage[],
): CompatibilityReport {
  const { sections, blocks } = index(layouts);
  const changes: CompatibilityChange[] = [];
  const reasons = new Map<string, { layout: LayoutUsage; list: Reason[]; keys: Set<string> }>();

  const addReason = (
    layout: LayoutUsage,
    code: string,
    path: string,
    params: Record<string, unknown> = {},
  ) => {
    let entry = reasons.get(layout.layout_id);
    if (!entry) {
      entry = { layout, list: [], keys: new Set() };
      reasons.set(layout.layout_id, entry);
    }
    const key = `${code}|${path}|${canonicalJson(params)}`;
    if (entry.keys.has(key) || entry.list.length >= MAX_REASONS) return;
    entry.keys.add(key);
    entry.list.push({ code, path, message_key: `layouts.attention.${code}`, params });
  };

  /** Records a change; for `used` it is breaking only when `collect` found something. */
  const record = (
    kind: string,
    path: string,
    cls: ChangeClassification | 'used',
    collect?: (
      add: (layout: LayoutUsage, code: string, p: string, params?: Record<string, unknown>) => void,
    ) => void,
  ) => {
    if (cls !== 'used') return void changes.push({ kind, path, class: cls });
    const hits: string[] = [];
    collect?.((layout, code, p, params) => {
      hits.push(code);
      addReason(layout, code, p, params);
    });
    changes.push({ kind, path, class: hits.length > 0 ? 'breaking' : 'non_breaking' });
  };

  const sectionsOfType = (type: string) => sections.filter((hit) => hit.node.type === type);
  const blocksOfType = (type: string) => blocks.filter((hit) => hit.node.type === type);
  const labelDiff = (
    kind: string,
    path: string,
    a: { label?: unknown; help?: unknown; deprecated?: boolean },
    b: typeof a,
  ) => {
    if (!deepEqual(a.label ?? null, b.label ?? null))
      record(`${kind}_label_changed`, path, 'non_breaking');
    if (!deepEqual(a.help ?? null, b.help ?? null))
      record(`${kind}_help_changed`, path, 'non_breaking');
    if ((a.deprecated ?? false) !== (b.deprecated ?? false)) {
      record(`${kind}_${b.deprecated ? 'deprecated' : 'undeprecated'}`, path, 'non_breaking');
    }
  };

  // ---- fields ----
  function diffFields(
    oldFields: Record<string, FieldSpec> | undefined,
    newFields: Record<string, FieldSpec> | undefined,
    path: string,
    nodesOf: () => { layout: LayoutUsage; node: SectionNode | BlockNode; path: string }[],
    parts: string[] = [],
  ): void {
    const o = oldFields ?? {};
    const n = newFields ?? {};
    for (const key of Object.keys(n)) {
      const here = `${path}.${key}`;
      const next = n[key] as FieldSpec;
      const prev = o[key];
      const fieldParts = [...parts, key];
      if (!prev) {
        if (next['required'] === true && next['default'] === undefined) {
          record('field_added_required', here, 'used', (add) => {
            for (const hit of nodesOf())
              add(hit.layout, 'REQUIRED', hit.path, { field: fieldParts.join('.') });
          });
        } else record('field_added', here, 'non_breaking');
        continue;
      }
      labelDiff('field', here, prev as never, next as never);
      if (prev.type !== next.type) {
        record('field_type_changed', here, 'used', (add) => {
          for (const hit of nodesOf()) {
            if (valuesAt(hit.node.fields, fieldParts).length > 0) {
              add(hit.layout, 'FIELD_TYPE_CHANGED', hit.path, { field: fieldParts.join('.') });
            }
          }
        });
        continue;
      }
      if (prev['translatable'] === true && next['translatable'] !== true) {
        record('field_translatable_removed', here, 'used', (add) => {
          const hits = nodesOf();
          for (const hit of hits) {
            const translated = hit.layout.translated?.some(
              (t) =>
                t.node_id === hit.node.id &&
                (t.path === fieldParts.join('.') || t.path.startsWith(`${fieldParts.join('.')}.`)),
            );
            if (translated)
              add(hit.layout, 'FIELD_TRANSLATABLE_REMOVED', hit.path, {
                field: fieldParts.join('.'),
              });
          }
        });
      }
      if (prev['required'] !== true && next['required'] === true && next['default'] === undefined) {
        record('field_made_required', here, 'used', (add) => {
          for (const hit of nodesOf()) {
            if (valuesAt(hit.node.fields, fieldParts).length === 0) {
              add(hit.layout, 'REQUIRED', hit.path, { field: fieldParts.join('.') });
            }
          }
        });
      }
      if (next.type === 'select') {
        const gone = removedFrom(
          (asList(prev['options']) as { value: string }[]).map((option) => option.value),
          (asList(next['options']) as { value: string }[]).map((option) => option.value),
        );
        if (gone.length > 0) {
          record('field_option_removed', here, 'used', (add) => {
            for (const hit of nodesOf()) {
              for (const value of valuesAt(hit.node.fields, fieldParts)) {
                if (gone.includes(String(value)))
                  add(hit.layout, 'FIELD_OPTION_REMOVED', hit.path, {
                    field: fieldParts.join('.'),
                    value,
                  });
              }
            }
          });
        }
      }
      if (tightened(prev, next)) record('field_constraint_tightened', here, 'warning');
      if (next.type === 'list' && isRecord(prev['item']) && isRecord(next['item'])) {
        diffFields(
          prev['item'] as Record<string, FieldSpec>,
          next['item'] as Record<string, FieldSpec>,
          `${here}.item`,
          nodesOf,
          fieldParts,
        );
      }
    }
    for (const key of Object.keys(o)) {
      if (!Object.hasOwn(n, key)) record('field_removed', `${path}.${key}`, 'warning');
    }
  }

  // ---- blocks ----
  const oldBlocks = before?.blocks ?? {};
  for (const key of Object.keys(after.blocks)) {
    const next = after.blocks[key] as BlockDefinition;
    const prev = oldBlocks[key];
    const path = `blocks.${key}`;
    if (!prev) {
      record('block_added', path, 'non_breaking');
      continue;
    }
    labelDiff('block', path, prev, next);
    if ((prev.on_unavailable ?? 'hide_block') !== (next.on_unavailable ?? 'hide_block')) {
      record('block_on_unavailable_changed', path, 'non_breaking');
    }
    diffFields(prev.fields, next.fields, `${path}.fields`, () =>
      blocksOfType(key).map((hit) => ({ layout: hit.layout, node: hit.node, path: hit.path })),
    );
  }
  for (const key of Object.keys(oldBlocks)) {
    if (Object.hasOwn(after.blocks, key)) continue;
    record('block_removed', `blocks.${key}`, 'used', (add) => {
      for (const hit of blocksOfType(key))
        add(hit.layout, 'BLOCK_TYPE_REMOVED', hit.path, { type: key });
    });
  }

  // ---- sections ----
  const oldSections = before?.sections ?? {};
  for (const key of Object.keys(after.sections)) {
    const next = after.sections[key] as SectionDefinition;
    const prev = oldSections[key];
    const path = `sections.${key}`;
    if (!prev) {
      record('section_added', path, 'non_breaking');
      continue;
    }
    labelDiff('section', path, prev, next);
    if (
      prev.default_layout !== next.default_layout ||
      prev.hide_when_empty !== next.hide_when_empty
    ) {
      record('section_settings_changed', path, 'non_breaking');
    }
    diffFields(prev.fields, next.fields, `${path}.fields`, () =>
      sectionsOfType(key).map((hit) => ({ layout: hit.layout, node: hit.node, path: hit.path })),
    );
    for (const variant of next.variants ?? []) {
      if (!(prev.variants ?? []).includes(variant))
        record('variant_added', `${path}.variants.${variant}`, 'non_breaking');
    }
    for (const variant of prev.variants ?? []) {
      if ((next.variants ?? []).includes(variant)) continue;
      record('variant_removed', `${path}.variants.${variant}`, 'used', (add) => {
        for (const hit of sectionsOfType(key)) {
          if (hit.node.variant === variant)
            add(hit.layout, 'VARIANT_REMOVED', hit.path, { variant });
        }
      });
    }
    for (const option of Object.keys(next.layouts)) {
      const optPath = `${path}.layouts.${option}`;
      const a = next.layouts[option] as LayoutOptionDefinition;
      const b = prev.layouts[option];
      if (!b) {
        record('layout_option_added', optPath, 'non_breaking');
        continue;
      }
      labelDiff('layout_option', optPath, b, a);
      diffOption(key, option, b, a, optPath);
    }
    for (const option of Object.keys(prev.layouts)) {
      if (Object.hasOwn(next.layouts, option)) continue;
      record('layout_option_removed', `${path}.layouts.${option}`, 'used', (add) => {
        for (const hit of sectionsOfType(key)) {
          if (hit.node.layout === option)
            add(hit.layout, 'LAYOUT_OPTION_REMOVED', hit.path, { layout: option });
        }
      });
    }
  }
  for (const key of Object.keys(oldSections)) {
    if (Object.hasOwn(after.sections, key)) continue;
    record('section_removed', `sections.${key}`, 'used', (add) => {
      for (const hit of sectionsOfType(key))
        add(hit.layout, 'SECTION_TYPE_REMOVED', hit.path, { type: key });
    });
  }

  function diffOption(
    sectionKey: string,
    option: string,
    prev: LayoutOptionDefinition,
    next: LayoutOptionDefinition,
    path: string,
  ): void {
    const uses = () => sectionsOfType(sectionKey).filter((hit) => hit.node.layout === option);
    const names = new Set([...areasOf(prev), ...areasOf(next)]);
    for (const area of names) {
      const here = `${path}.slots.${area}`;
      const a = slotOf(prev, area);
      const b = slotOf(next, area);
      if (!a && b) {
        if (b.required === true) {
          record('slot_added_required', here, 'used', (add) => {
            for (const hit of uses()) {
              if (!Object.hasOwn(hit.node.slots, area))
                add(hit.layout, 'SLOT_REQUIRED', `${hit.path}.slots.${area}`, { slot: area });
            }
          });
        } else record('slot_added', here, 'non_breaking');
        continue;
      }
      if (a && !b) {
        record('slot_removed', here, 'used', (add) => {
          for (const hit of uses()) {
            if (Object.hasOwn(hit.node.slots, area))
              add(hit.layout, 'SLOT_REMOVED', `${hit.path}.slots.${area}`, { slot: area });
          }
        });
        continue;
      }
      if (!a || !b) continue;
      const gone = removedFrom(a.accepts, b.accepts);
      if (gone.length > 0) {
        record('slot_accepts_narrowed', here, 'used', (add) => {
          for (const hit of uses()) {
            const block = hit.node.slots[area];
            if (block && gone.includes(block.type)) {
              add(hit.layout, 'SLOT_TYPE_NOT_ALLOWED', `${hit.path}.slots.${area}`, {
                slot: area,
                type: block.type,
              });
            }
          }
        });
      } else if (!deepEqual([...a.accepts].sort(), [...b.accepts].sort())) {
        record('slot_accepts_widened', here, 'non_breaking');
      }
      if (a.required !== true && b.required === true) {
        record('slot_made_required', here, 'used', (add) => {
          for (const hit of uses()) {
            if (!Object.hasOwn(hit.node.slots, area))
              add(hit.layout, 'SLOT_REQUIRED', `${hit.path}.slots.${area}`, { slot: area });
          }
        });
      }
    }
    if (!deepEqual(prev.areas, next.areas))
      record('layout_option_areas_changed', `${path}.areas`, 'non_breaking');
  }

  // ---- templates ----
  const oldTemplates = before?.templates ?? {};
  const layoutsOfTemplate = (key: string) =>
    layouts.filter((layout) => layout.template_key === key);
  for (const key of Object.keys(after.templates)) {
    const next = after.templates[key] as TemplateDefinition;
    const prev = oldTemplates[key];
    const path = `templates.${key}`;
    if (!prev) {
      record('template_added', path, 'non_breaking');
      continue;
    }
    labelDiff('template', path, prev, next);
    for (const target of next.targets) {
      if (!prev.targets.includes(target))
        record('template_target_added', `${path}.targets.${target}`, 'non_breaking');
    }
    for (const target of prev.targets) {
      if (next.targets.includes(target)) continue;
      record('template_target_removed', `${path}.targets.${target}`, 'used', (add) => {
        for (const layout of layoutsOfTemplate(key)) {
          if (layout.target.type === target)
            add(layout, 'TEMPLATE_TARGET_MISMATCH', '', { target_type: target });
        }
      });
    }
    for (const customKey of removedFrom(prev.custom_keys, next.custom_keys)) {
      record('template_custom_key_removed', `${path}.custom_keys.${customKey}`, 'used', (add) => {
        for (const layout of layoutsOfTemplate(key)) {
          if (layout.target.type === 'custom' && layout.target.key === customKey) {
            add(layout, 'TEMPLATE_TARGET_MISMATCH', '', { custom_key: customKey });
          }
        }
      });
    }
    diffZones(key, prev, next, path);
  }
  for (const key of Object.keys(oldTemplates)) {
    if (Object.hasOwn(after.templates, key)) continue;
    record('template_removed', `templates.${key}`, 'used', (add) => {
      for (const layout of layoutsOfTemplate(key))
        add(layout, 'TEMPLATE_UNKNOWN', '', { template: key });
    });
  }

  function diffZones(
    templateKey: string,
    prev: TemplateDefinition,
    next: TemplateDefinition,
    path: string,
  ): void {
    const zoneHits = (zone: string) =>
      sections.filter((hit) => hit.layout.template_key === templateKey && hit.zone === zone);
    const count = (layout: LayoutUsage, zone: string) =>
      Math.max(0, ...layout.documents.map((doc) => doc.document.zones[zone]?.length ?? 0));
    const countMin = (layout: LayoutUsage, zone: string) =>
      Math.min(...layout.documents.map((doc) => doc.document.zones[zone]?.length ?? 0));
    for (const zone of next.zones) {
      const here = `${path}.zones.${zone.key}`;
      const old: ZoneDefinition | undefined = prev.zones.find(
        (candidate) => candidate.key === zone.key,
      );
      if (!old) {
        if ((zone.min ?? 0) > 0 && zone.mode !== 'fixed') {
          record('zone_added_required', here, 'used', (add) => {
            for (const layout of layoutsOfTemplate(templateKey)) {
              if (countMin(layout, zone.key) < (zone.min ?? 0))
                add(layout, 'ZONE_LIMIT', `zones.${zone.key}`, { min: zone.min });
            }
          });
        } else record('zone_added', here, 'non_breaking');
        continue;
      }
      labelDiff('zone', here, old, zone);
      const oldMode = old.mode ?? 'open';
      const newMode = zone.mode ?? 'open';
      if (oldMode !== newMode) {
        if (oldMode === 'open' && newMode !== 'open') {
          record('zone_mode_changed', here, 'used', (add) => {
            for (const layout of layoutsOfTemplate(templateKey)) {
              const differs = layout.documents.some((doc) => {
                const list = doc.document.zones[zone.key] ?? [];
                if (newMode === 'fixed') return list.length > 0;
                const defaults = (zone.default ?? []).map(
                  (entry) => `${entry.type}|${entry.layout ?? ''}`,
                );
                const actual = list.map((node) => `${node.type}|${node.layout}`);
                return !deepEqual(
                  defaults.map((entry) => entry.split('|')[0]),
                  actual.map((entry) => entry.split('|')[0]),
                );
              });
              if (differs)
                add(layout, 'ZONE_STRUCTURE_LOCKED', `zones.${zone.key}`, { mode: newMode });
            }
          });
        } else record('zone_mode_changed', here, 'non_breaking');
      }
      for (const type of removedFrom(old.accepts, zone.accepts)) {
        record('zone_accepts_narrowed', `${here}.accepts`, 'used', (add) => {
          for (const hit of zoneHits(zone.key)) {
            if (hit.node.type === type)
              add(hit.layout, 'SECTION_TYPE_NOT_ALLOWED', hit.path, { type });
          }
        });
      }
      if (zone.max !== undefined && zone.max < (old.max ?? 30)) {
        record('zone_max_lowered', `${here}.max`, 'used', (add) => {
          for (const layout of layoutsOfTemplate(templateKey)) {
            if (count(layout, zone.key) > (zone.max ?? 30))
              add(layout, 'ZONE_LIMIT', `zones.${zone.key}`, { max: zone.max });
          }
        });
      }
      if ((zone.min ?? 0) > (old.min ?? 0)) {
        record('zone_min_raised', `${here}.min`, 'used', (add) => {
          for (const layout of layoutsOfTemplate(templateKey)) {
            if (countMin(layout, zone.key) < (zone.min ?? 0))
              add(layout, 'ZONE_LIMIT', `zones.${zone.key}`, { min: zone.min });
          }
        });
      }
    }
    for (const zone of prev.zones) {
      if (next.zones.some((candidate) => candidate.key === zone.key)) continue;
      record('zone_removed', `${path}.zones.${zone.key}`, 'used', (add) => {
        for (const layout of layoutsOfTemplate(templateKey)) {
          if (count(layout, zone.key) > 0)
            add(layout, 'ZONE_UNKNOWN', `zones.${zone.key}`, { zone: zone.key });
        }
      });
    }
  }

  const affected: AffectedLayout[] = [...reasons.values()].map(({ layout, list }) => ({
    layout_id: layout.layout_id,
    target: layout.target,
    channel_id: layout.channel_id,
    reasons: list,
  }));
  const count = (cls: ChangeClassification) =>
    changes.filter((change) => change.class === cls).length;
  return {
    changes,
    affected,
    counts: {
      changes: changes.length,
      non_breaking: count('non_breaking'),
      warnings: count('warning'),
      breaking: count('breaking'),
      affected_layouts: affected.length,
    },
  };
}

/** §8.6 "Tighten field constraints": values stay valid in revisions, the next edit must comply. */
function tightened(a: FieldSpec, b: FieldSpec): boolean {
  const num = (key: string) => [a[key], b[key]] as [number | undefined, number | undefined];
  const lower = (key: string) => {
    const [x, y] = num(key);
    return typeof y === 'number' && (typeof x !== 'number' || y < x);
  };
  const higher = (key: string) => {
    const [x, y] = num(key);
    return typeof y === 'number' && (typeof x !== 'number' || y > x);
  };
  const narrowed = (key: string) =>
    removedFrom(a[key], b[key]).length > 0 || (a[key] === undefined && b[key] !== undefined);
  switch (b.type) {
    case 'text':
      return (
        lower('max') ||
        (a['pattern'] !== b['pattern'] && b['pattern'] !== undefined) ||
        (a['multiline'] === true && b['multiline'] !== true)
      );
    case 'rich_text':
      return lower('max_bytes') || narrowed('blocks');
    case 'number':
      return (
        higher('min') ||
        lower('max') ||
        (a['integer'] !== true && b['integer'] === true) ||
        (a['step'] !== b['step'] && b['step'] !== undefined)
      );
    case 'asset':
      return (
        narrowed('kinds') ||
        (!deepEqual(a['aspect_ratio'] ?? null, b['aspect_ratio'] ?? null) &&
          b['aspect_ratio'] !== undefined) ||
        higher('min_width') ||
        higher('min_height')
      );
    case 'link':
      return (
        narrowed('allow') ||
        narrowed('entity_types') ||
        (a['label'] !== 'required' && b['label'] === 'required') ||
        lower('label_max')
      );
    case 'product_list':
      return lower('max') || higher('min') || narrowed('sources');
    case 'list':
      return lower('max') || higher('min');
    case 'date_time':
      return (
        (typeof b['min'] === 'string' &&
          b['min'] > (typeof a['min'] === 'string' ? a['min'] : '')) ||
        (typeof b['max'] === 'string' && (typeof a['max'] !== 'string' || b['max'] < a['max']))
      );
    case 'boolean':
    case 'brand':
    case 'category':
    case 'collection':
    case 'page':
    case 'product':
    case 'select':
      return false;
  }
}
