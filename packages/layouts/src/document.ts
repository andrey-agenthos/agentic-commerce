import { validateFields, type Reference, type ValueContext } from './fields.js';
import { structureChangedZones } from './classify.js';
import {
  LIMITS,
  NODE_ID_PATTERN,
  type BlockNode,
  type Definitions,
  type FieldSpec,
  type Issue,
  type LayoutDocument,
  type SectionNode,
  type TargetType,
} from './types.js';
import { Issues, isRecord, join, newNodeId, type Json } from './util.js';

// F27 §8.4: validation of a draft against the client's active definitions, on every write path.

export type ValidateOptions = {
  templateKey: string;
  /** The layout's target type (TEMPLATE_TARGET_MISMATCH). */
  targetType?: TargetType;
  /** `write` for every draft write; `publish` adds required fields and slots and zone minimums. */
  phase: 'write' | 'publish';
  /** The stored draft: ids of nodes in it are kept, others are new; `content_only` zones must not change structure from it. */
  previous?: LayoutDocument | null;
  newId?: () => string;
  /** Zone defaults are checked before the template's targets matter. */
  skipTargetCheck?: boolean;
};

export type ValidateResult = {
  valid: boolean;
  issues: Issue[];
  warnings: Issue[];
  /** The document with server ids assigned and values normalized; null when it is unusable. */
  document: LayoutDocument | null;
  /** Assets and entities to look up; pass them with `checkReferences`. */
  references: Reference[];
};

type Known = { ids: Set<string>; types: Map<string, string> };

function collectKnown(previous: LayoutDocument | null | undefined): Known {
  const known: Known = { ids: new Set(), types: new Map() };
  const addValue = (value: unknown) => {
    if (Array.isArray(value)) {
      for (const entry of value) {
        if (isRecord(entry) && typeof entry['id'] === 'string' && !('type' in entry)) {
          known.ids.add(entry['id']);
        }
        addValue(entry);
      }
    } else if (isRecord(value)) Object.values(value).forEach(addValue);
  };
  const addBlock = (block: BlockNode) => {
    known.ids.add(block.id);
    known.types.set(block.id, block.type);
    addValue(block.fields);
  };
  for (const sections of Object.values(previous?.zones ?? {})) {
    for (const section of sections) {
      known.ids.add(section.id);
      known.types.set(section.id, section.type);
      addValue(section.fields);
      Object.values(section.slots).forEach(addBlock);
      (section.unplaced ?? []).forEach(addBlock);
    }
  }
  return known;
}

/** Walks every section and block of a document. */
export function forEachNode(
  doc: LayoutDocument,
  visit: (
    node: SectionNode | BlockNode,
    info: { kind: 'section' | 'block'; zone: string; section: SectionNode },
  ) => void,
): void {
  for (const [zone, sections] of Object.entries(doc.zones)) {
    for (const section of sections) {
      visit(section, { kind: 'section', zone, section });
      for (const block of Object.values(section.slots))
        visit(block, { kind: 'block', zone, section });
      for (const block of section.unplaced ?? []) visit(block, { kind: 'block', zone, section });
    }
  }
}

const SECTION_KEYS = ['id', 'type', 'layout', 'variant', 'fields', 'slots', 'unplaced'];
const BLOCK_KEYS = ['id', 'type', 'fields'];

export function validateDocument(
  input: unknown,
  defs: Definitions,
  options: ValidateOptions,
): ValidateResult {
  const issues = new Issues();
  const warnings: Issue[] = [];
  const references: Reference[] = [];
  const fail = (): ValidateResult => ({
    valid: false,
    issues: issues.list,
    warnings,
    document: null,
    references,
  });

  if (!isRecord(input)) {
    issues.invalid('', 'object');
    return fail();
  }
  if (Buffer.byteLength(JSON.stringify(input)) > LIMITS.documentBytes) {
    issues.add('PAYLOAD_TOO_LARGE', '', { max_bytes: LIMITS.documentBytes });
    return fail();
  }
  for (const key of Object.keys(input)) {
    if (key !== 'format' && key !== 'zones') issues.invalid(key, 'unknown_key');
  }
  if (input['format'] !== 1) issues.invalid('format', 'format_unsupported', { supported: [1] });
  const template = Object.hasOwn(defs.templates, options.templateKey)
    ? defs.templates[options.templateKey]
    : undefined;
  if (!template) {
    issues.add('TEMPLATE_UNKNOWN', '', { template: options.templateKey });
    return fail();
  }
  if (
    !options.skipTargetCheck &&
    options.targetType &&
    !template.targets.includes(options.targetType)
  ) {
    issues.add('TEMPLATE_TARGET_MISMATCH', '', {
      template: options.templateKey,
      target_type: options.targetType,
    });
  }
  const zones = input['zones'];
  if (!isRecord(zones)) {
    issues.add(zones === undefined ? 'REQUIRED' : 'INVALID', 'zones');
    return fail();
  }

  const known = collectKnown(options.previous);
  const used = new Set<string>();
  const generate = options.newId ?? (() => newNodeId());
  const fresh = (): string => {
    let id = generate();
    while (used.has(id) || known.ids.has(id)) id = generate();
    used.add(id);
    return id;
  };
  const claim = (raw: unknown, type: string): { id: string; isNew: boolean } => {
    if (
      typeof raw === 'string' &&
      NODE_ID_PATTERN.test(raw) &&
      known.ids.has(raw) &&
      !used.has(raw)
    ) {
      const before = known.types.get(raw);
      if (before === undefined || before === type) {
        used.add(raw);
        return { id: raw, isNew: false };
      }
    }
    return { id: fresh(), isNew: true };
  };
  const ctx = (phase: 'write' | 'publish'): ValueContext => ({
    phase,
    issues,
    warnings,
    references,
    previousIds: known.ids,
    newId: fresh,
  });

  const output: LayoutDocument = { format: 1, zones: {} };
  let nodes = 0;

  function checkSection(
    raw: unknown,
    path: string,
    zone: { accepts?: string[] },
    zoneKey: string,
  ): SectionNode | undefined {
    if (!isRecord(raw)) return issues.invalid(path, 'object');
    for (const key of Object.keys(raw)) {
      if (!SECTION_KEYS.includes(key)) issues.invalid(join(path, key), 'unknown_key');
    }
    nodes += 1;
    const type = raw['type'];
    if (typeof type !== 'string') return issues.add('REQUIRED', join(path, 'type'));
    const definition = Object.hasOwn(defs.sections, type) ? defs.sections[type] : undefined;
    if (!definition || !(zone.accepts ?? []).includes(type)) {
      return issues.add('SECTION_TYPE_NOT_ALLOWED', join(path, 'type'), {
        type,
        zone: zoneKey,
      });
    }
    const { id, isNew } = claim(raw['id'], type);
    if (isNew && definition.deprecated === true)
      issues.add('SECTION_DEPRECATED', join(path, 'type'), { type });
    const layout = raw['layout'] ?? definition.default_layout;
    if (typeof layout !== 'string' || !Object.hasOwn(definition.layouts, layout)) {
      return issues.add('LAYOUT_OPTION_UNKNOWN', join(path, 'layout'), {
        layout: typeof layout === 'string' ? layout : '',
      });
    }
    const option = definition.layouts[layout];
    if (!option) return undefined;
    if (option.deprecated === true && (isNew || previousLayout(id) !== layout)) {
      issues.add('LAYOUT_OPTION_DEPRECATED', join(path, 'layout'), { layout });
    }
    const variant = raw['variant'] ?? null;
    if (
      variant !== null &&
      (typeof variant !== 'string' || !(definition.variants ?? []).includes(variant))
    ) {
      issues.invalid(join(path, 'variant'), 'variant_unknown');
    }
    const fields = validateFields(
      definition.fields,
      raw['fields'],
      join(path, 'fields'),
      ctx(options.phase),
    );

    const slots: Record<string, BlockNode> = {};
    const rawSlots = raw['slots'] ?? {};
    if (!isRecord(rawSlots)) issues.invalid(join(path, 'slots'), 'object');
    else {
      const areas = areaSet(option.areas.desktop);
      for (const [slotKey, rawBlock] of Object.entries(rawSlots)) {
        const slotPath = join(path, `slots.${slotKey}`);
        const slot = option.slots[slotKey] ?? (areas.has(slotKey) ? option.slots['*'] : undefined);
        if (!slot) {
          issues.add('SLOT_UNKNOWN', slotPath, { slot: slotKey });
          continue;
        }
        const block = checkBlock(rawBlock, slotPath, slot.accepts, options.phase);
        if (block) slots[slotKey] = block;
      }
      if (options.phase === 'publish') {
        const names = [...areas];
        for (const name of names) {
          const slot = option.slots[name] ?? option.slots['*'];
          if (slot?.required === true && !Object.hasOwn(slots, name)) {
            issues.add('SLOT_REQUIRED', join(path, `slots.${name}`), { slot: name });
          }
        }
      }
    }
    const unplaced: BlockNode[] = [];
    const rawUnplaced = raw['unplaced'] ?? [];
    if (!Array.isArray(rawUnplaced)) issues.invalid(join(path, 'unplaced'), 'array');
    else {
      rawUnplaced.forEach((entry: unknown, index) => {
        const block = checkBlock(entry, join(path, `unplaced[${String(index)}]`), null, 'write');
        if (block) unplaced.push(block);
      });
    }
    const node: SectionNode = {
      id,
      type,
      layout,
      variant: variant as string | null,
      fields,
      slots,
    };
    if (unplaced.length > 0 || raw['unplaced'] !== undefined) node.unplaced = unplaced;
    return node;
  }

  for (const [zoneKey, rawSections] of Object.entries(zones)) {
    const zonePath = `zones.${zoneKey}`;
    const zone = template.zones.find((candidate) => candidate.key === zoneKey);
    if (!zone) {
      issues.add('ZONE_UNKNOWN', zonePath, { zone: zoneKey });
      continue;
    }
    if (zone.mode === 'fixed') {
      issues.add('ZONE_FIXED', zonePath);
      continue;
    }
    if (!Array.isArray(rawSections)) {
      issues.invalid(zonePath, 'array');
      continue;
    }
    const max = Math.min(zone.max ?? LIMITS.sectionsPerZone, LIMITS.sectionsPerZone);
    if (rawSections.length > max) issues.add('ZONE_LIMIT', zonePath, { max });
    const sections: SectionNode[] = [];
    rawSections.forEach((raw: unknown, index) => {
      const section = checkSection(raw, `${zonePath}[${String(index)}]`, zone, zoneKey);
      if (section) sections.push(section);
    });
    output.zones[zoneKey] = sections;
  }

  function checkBlock(
    raw: unknown,
    path: string,
    accepts: readonly string[] | null,
    phase: 'write' | 'publish',
  ): BlockNode | undefined {
    if (!isRecord(raw)) return issues.invalid(path, 'object');
    for (const key of Object.keys(raw)) {
      if (!BLOCK_KEYS.includes(key)) issues.invalid(join(path, key), 'unknown_key');
    }
    nodes += 1;
    const type = raw['type'];
    if (typeof type !== 'string') return issues.add('REQUIRED', join(path, 'type'));
    const definition = Object.hasOwn(defs.blocks, type) ? defs.blocks[type] : undefined;
    if (!definition || (accepts !== null && !accepts.includes(type))) {
      return issues.add(accepts === null ? 'BLOCK_UNKNOWN' : 'SLOT_TYPE_NOT_ALLOWED', path, {
        type,
      });
    }
    const { id, isNew } = claim(raw['id'], type);
    if (isNew && definition.deprecated === true) issues.add('BLOCK_DEPRECATED', path, { type });
    const fields = validateFields(
      definition.fields,
      raw['fields'],
      join(path, 'fields'),
      ctx(phase),
    );
    return { id, type, fields };
  }

  function previousLayout(id: string): string | undefined {
    for (const sections of Object.values(options.previous?.zones ?? {})) {
      const found = sections.find((section) => section.id === id);
      if (found) return found.layout;
    }
    return undefined;
  }

  if (nodes > LIMITS.documentNodes) issues.add('TOO_MANY_ITEMS', '', { max: LIMITS.documentNodes });

  for (const zone of template.zones) {
    if (zone.mode === 'fixed') continue;
    const sections = output.zones[zone.key];
    if (options.phase === 'publish' && (sections?.length ?? 0) < (zone.min ?? 0)) {
      issues.add('ZONE_LIMIT', `zones.${zone.key}`, { min: zone.min });
    }
  }
  if (issues.list.length === 0 && options.previous) {
    const locked = new Set(
      template.zones.filter((zone) => zone.mode === 'content_only').map((zone) => zone.key),
    );
    for (const zone of structureChangedZones(options.previous, output)) {
      if (locked.has(zone)) issues.add('ZONE_STRUCTURE_LOCKED', `zones.${zone}`, { zone });
    }
  }
  return issues.list.length > 0
    ? fail()
    : { valid: true, issues: [], warnings, document: output, references };
}

function areaSet(rows: string[]): Set<string> {
  const names = new Set<string>();
  for (const row of rows) {
    for (const cell of row.trim().split(/\s+/)) if (!cell.startsWith('.')) names.add(cell);
  }
  return names;
}

/** The published form of a draft: `unplaced` blocks are never published or served (BR-F27-14). */
export function publishedForm(doc: LayoutDocument): LayoutDocument {
  const zones: Record<string, SectionNode[]> = {};
  for (const [zone, sections] of Object.entries(doc.zones)) {
    zones[zone] = sections.map((section) => {
      const copy = { ...section };
      delete copy.unplaced;
      return copy;
    });
  }
  return { format: 1, zones };
}

/** BR-F27-19: a new layout gets every non-fixed zone with the template's default sections and field defaults. */
export function seedDocument(
  defs: Definitions,
  templateKey: string,
  newId?: () => string,
): LayoutDocument {
  const template = defs.templates[templateKey];
  const zones: Json = {};
  const withDefaults = (
    specs: Record<string, FieldSpec> | undefined,
    values: Json | undefined,
  ): Json => {
    const out: Json = {};
    for (const [key, spec] of Object.entries(specs ?? {})) {
      if (spec['default'] !== undefined) out[key] = spec['default'];
    }
    return { ...out, ...(values ?? {}) };
  };
  for (const zone of template?.zones ?? []) {
    if (zone.mode === 'fixed') continue;
    zones[zone.key] = (zone.default ?? []).map((entry) => {
      const section = defs.sections[entry.type];
      return {
        type: entry.type,
        layout: entry.layout ?? section?.default_layout,
        variant: entry.variant ?? null,
        fields: withDefaults(section?.fields, entry.fields),
        slots: Object.fromEntries(
          Object.entries(entry.slots ?? {}).map(([slot, block]) => [
            slot,
            {
              type: block.type,
              fields: withDefaults(defs.blocks[block.type]?.fields, block.fields),
            },
          ]),
        ),
      };
    });
  }
  const result = validateDocument({ format: 1, zones }, defs, {
    templateKey,
    phase: 'write',
    skipTargetCheck: true,
    ...(newId ? { newId } : {}),
  });
  return result.document ?? { format: 1, zones: {} };
}

/**
 * BR-F27-14: switching a section's layout option keeps the blocks whose slot exists in the new
 * option and accepts their type; the others move to `unplaced` (kept in the draft, never served).
 * Pure; the caller validates the result and checks that the option is not deprecated.
 */
export function switchSectionLayout(
  defs: Definitions,
  section: SectionNode,
  layout: string,
  variant?: string | null,
): { section: SectionNode; moved: string[] } {
  const option = defs.sections[section.type]?.layouts[layout];
  const slots: Record<string, BlockNode> = {};
  const unplaced = [...(section.unplaced ?? [])];
  const moved: string[] = [];
  const areas = option ? areaSet(option.areas.desktop) : new Set<string>();
  for (const [slot, block] of Object.entries(section.slots)) {
    const spec = option
      ? (option.slots[slot] ?? (areas.has(slot) ? option.slots['*'] : undefined))
      : undefined;
    if (spec?.accepts.includes(block.type)) slots[slot] = block;
    else {
      unplaced.push(block);
      moved.push(block.id);
    }
  }
  const next: SectionNode = {
    ...section,
    layout,
    variant: variant === undefined ? (section.variant ?? null) : variant,
    slots,
  };
  if (unplaced.length > 0 || section.unplaced !== undefined) next.unplaced = unplaced;
  return { section: next, moved };
}
