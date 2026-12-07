import { checkFieldSpecs, checkHelp, checkLabel } from './fields.js';
import { validateDocument } from './document.js';
import {
  KEY_PATTERN,
  LAYOUT_KEY_PATTERN,
  LIMITS,
  ON_UNAVAILABLE,
  TARGET_TYPES,
  ZONE_MODES,
  type Definitions,
  type Issue,
  type ZoneDefaultSection,
} from './types.js';
import { canonicalJson, Issues, isRecord, join, sha256, type Json } from './util.js';

// F27 §8.1 and BR-F27-01: everything `layouts push` is checked for beyond the JSON Schema.

export type DefinitionsResult =
  | { valid: true; definitions: Definitions; issues: [] }
  | { valid: false; definitions: null; issues: Issue[] };

function onlyKeys(value: Json, allowed: readonly string[], path: string, issues: Issues): void {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) issues.invalid(join(path, key), 'unknown_key');
  }
}

/** Splits a `grid-template-areas` row list into cells, or null when it is not a rectangular grid. */
export function parseAreas(rows: unknown): string[][] | null {
  if (!Array.isArray(rows) || rows.length === 0 || rows.length > 12) return null;
  const grid: string[][] = [];
  for (const row of rows) {
    if (typeof row !== 'string') return null;
    const cells = row.trim().split(/\s+/);
    if (cells.length > 12 || cells.some((cell) => !/^(\.+|[a-z][a-z0-9_]{0,15})$/.test(cell))) {
      return null;
    }
    grid.push(cells.map((cell) => (cell.startsWith('.') ? '.' : cell)));
  }
  const width = grid[0]?.length ?? 0;
  return grid.every((cells) => cells.length === width) ? grid : null;
}

/** The distinct area names of a grid, or null when one of them is not a filled rectangle. */
export function areaNames(grid: string[][]): string[] | null {
  const boxes = new Map<string, { r0: number; r1: number; c0: number; c1: number; n: number }>();
  grid.forEach((cells, r) => {
    cells.forEach((name, c) => {
      if (name === '.') return;
      const box = boxes.get(name);
      if (box) {
        box.r0 = Math.min(box.r0, r);
        box.r1 = Math.max(box.r1, r);
        box.c0 = Math.min(box.c0, c);
        box.c1 = Math.max(box.c1, c);
        box.n += 1;
      } else boxes.set(name, { r0: r, r1: r, c0: c, c1: c, n: 1 });
    });
  });
  for (const box of boxes.values()) {
    if ((box.r1 - box.r0 + 1) * (box.c1 - box.c0 + 1) !== box.n) return null;
  }
  return [...boxes.keys()];
}

const sameSet = (a: string[], b: string[]): boolean =>
  a.length === b.length && a.every((x) => b.includes(x));

function checkAccepts(
  value: unknown,
  known: Set<string>,
  path: string,
  issues: Issues,
  unknownCode: string,
): void {
  if (!Array.isArray(value) || value.length === 0) {
    return issues.add(value === undefined ? 'REQUIRED' : 'INVALID', path);
  }
  const seen = new Set<string>();
  value.forEach((entry: unknown, index) => {
    const here = `${path}[${String(index)}]`;
    if (typeof entry !== 'string' || !known.has(entry)) {
      issues.add(unknownCode, here, { type: String(entry) });
    } else if (seen.has(entry)) issues.invalid(here, 'duplicate');
    seen.add(String(entry));
  });
}

function checkLayoutOption(
  key: string,
  raw: unknown,
  blocks: Set<string>,
  path: string,
  issues: Issues,
): void {
  if (!LAYOUT_KEY_PATTERN.test(key)) issues.invalid(path, 'key_format');
  if (!isRecord(raw)) return issues.invalid(path, 'object');
  onlyKeys(raw, ['label', 'help', 'areas', 'slots', 'deprecated'], path, issues);
  checkLabel(raw['label'], join(path, 'label'), issues);
  checkHelp(raw['help'], join(path, 'help'), issues);
  if (raw['deprecated'] !== undefined && typeof raw['deprecated'] !== 'boolean') {
    issues.invalid(join(path, 'deprecated'), 'boolean');
  }

  const areas = raw['areas'];
  const slots = raw['slots'];
  let desktop: string[] = [];
  if (!isRecord(areas)) {
    issues.add(areas === undefined ? 'REQUIRED' : 'INVALID', join(path, 'areas'));
  } else {
    onlyKeys(areas, ['desktop', 'tablet', 'mobile'], join(path, 'areas'), issues);
    for (const breakpoint of ['desktop', 'tablet', 'mobile']) {
      const rows = areas[breakpoint];
      const here = join(path, `areas.${breakpoint}`);
      if (rows === undefined) {
        if (breakpoint === 'desktop') issues.add('REQUIRED', here);
        continue;
      }
      const grid = parseAreas(rows);
      const names = grid ? areaNames(grid) : null;
      if (!grid) issues.invalid(here, 'areas_grid');
      else if (!names) issues.invalid(here, 'area_not_rectangle');
      else if (breakpoint === 'desktop') desktop = names;
      else if (desktop.length > 0 && !sameSet(names, desktop))
        issues.invalid(here, 'areas_mismatch');
    }
  }
  if (!isRecord(slots) || Object.keys(slots).length === 0) {
    return issues.add(slots === undefined ? 'REQUIRED' : 'INVALID', join(path, 'slots'));
  }
  const explicit = Object.keys(slots).filter((slot) => slot !== '*');
  if (desktop.length > LIMITS.slots) {
    issues.add('TOO_MANY_ITEMS', join(path, 'slots'), { max: LIMITS.slots });
  }
  for (const slot of Object.keys(slots)) {
    const here = join(path, `slots.${slot}`);
    const spec = slots[slot];
    if (slot !== '*' && !/^[a-z][a-z0-9_]{0,15}$/.test(slot)) issues.invalid(here, 'key_format');
    if (slot !== '*' && desktop.length > 0 && !desktop.includes(slot)) {
      issues.invalid(here, 'slot_not_in_areas');
    }
    if (!isRecord(spec)) {
      issues.invalid(here, 'object');
      continue;
    }
    onlyKeys(spec, ['accepts', 'required'], here, issues);
    if (spec['required'] !== undefined && typeof spec['required'] !== 'boolean') {
      issues.invalid(join(here, 'required'), 'boolean');
    }
    checkAccepts(spec['accepts'], blocks, join(here, 'accepts'), issues, 'BLOCK_UNKNOWN');
  }
  if (!Object.hasOwn(slots, '*')) {
    for (const name of desktop) {
      if (!explicit.includes(name)) {
        issues.invalid(join(path, 'slots'), 'area_without_slot', { area: name });
      }
    }
  }
}

function checkSection(raw: unknown, blocks: Set<string>, path: string, issues: Issues): void {
  if (!isRecord(raw)) return issues.invalid(path, 'object');
  onlyKeys(
    raw,
    [
      'label',
      'help',
      'fields',
      'variants',
      'default_layout',
      'hide_when_empty',
      'layouts',
      'deprecated',
    ],
    path,
    issues,
  );
  checkLabel(raw['label'], join(path, 'label'), issues);
  checkHelp(raw['help'], join(path, 'help'), issues);
  checkFieldSpecs(raw['fields'], join(path, 'fields'), issues);
  for (const flag of ['hide_when_empty', 'deprecated']) {
    if (raw[flag] !== undefined && typeof raw[flag] !== 'boolean') {
      issues.invalid(join(path, flag), 'boolean');
    }
  }
  const variants = raw['variants'];
  if (variants !== undefined) {
    if (!Array.isArray(variants)) issues.invalid(join(path, 'variants'), 'array');
    else {
      if (variants.length > LIMITS.variants) {
        issues.add('TOO_MANY_ITEMS', join(path, 'variants'), { max: LIMITS.variants });
      }
      const seen = new Set<string>();
      variants.forEach((variant: unknown, index) => {
        const here = join(path, `variants[${String(index)}]`);
        if (typeof variant !== 'string' || !KEY_PATTERN.test(variant)) {
          issues.invalid(here, 'key_format');
        } else if (seen.has(variant)) issues.invalid(here, 'duplicate');
        else seen.add(variant);
      });
    }
  }
  const layouts = raw['layouts'];
  if (!isRecord(layouts) || Object.keys(layouts).length === 0) {
    return issues.add(layouts === undefined ? 'REQUIRED' : 'INVALID', join(path, 'layouts'));
  }
  const options = Object.keys(layouts);
  if (options.length > LIMITS.layoutOptions) {
    issues.add('TOO_MANY_ITEMS', join(path, 'layouts'), { max: LIMITS.layoutOptions });
  }
  const preferred = raw['default_layout'];
  if (preferred !== undefined && (typeof preferred !== 'string' || !options.includes(preferred))) {
    issues.add('LAYOUT_OPTION_UNKNOWN', join(path, 'default_layout'));
  }
  for (const option of options) {
    checkLayoutOption(option, layouts[option], blocks, join(path, `layouts.${option}`), issues);
  }
}

function checkTemplate(raw: unknown, sections: Set<string>, path: string, issues: Issues): void {
  if (!isRecord(raw)) return issues.invalid(path, 'object');
  onlyKeys(raw, ['label', 'help', 'targets', 'custom_keys', 'zones', 'deprecated'], path, issues);
  checkLabel(raw['label'], join(path, 'label'), issues);
  checkHelp(raw['help'], join(path, 'help'), issues);
  if (raw['deprecated'] !== undefined && typeof raw['deprecated'] !== 'boolean') {
    issues.invalid(join(path, 'deprecated'), 'boolean');
  }
  const targets = raw['targets'];
  if (!Array.isArray(targets) || targets.length === 0) {
    issues.add(targets === undefined ? 'REQUIRED' : 'INVALID', join(path, 'targets'));
  } else {
    targets.forEach((target: unknown, index) => {
      if (typeof target !== 'string' || !(TARGET_TYPES as readonly string[]).includes(target)) {
        issues.invalid(join(path, `targets[${String(index)}]`), 'target_unknown');
      }
    });
  }
  const custom = Array.isArray(targets) && targets.includes('custom');
  const keys = raw['custom_keys'];
  if (custom && (!Array.isArray(keys) || keys.length === 0)) {
    issues.add('REQUIRED', join(path, 'custom_keys'));
  } else if (!custom && keys !== undefined) {
    issues.invalid(join(path, 'custom_keys'), 'custom_keys_without_custom');
  } else if (Array.isArray(keys)) {
    keys.forEach((key: unknown, index) => {
      if (typeof key !== 'string' || !KEY_PATTERN.test(key)) {
        issues.invalid(join(path, `custom_keys[${String(index)}]`), 'key_format');
      }
    });
  }
  const zones = raw['zones'];
  if (!Array.isArray(zones) || zones.length === 0) {
    return issues.add(zones === undefined ? 'REQUIRED' : 'INVALID', join(path, 'zones'));
  }
  if (zones.length > LIMITS.zones) {
    issues.add('TOO_MANY_ITEMS', join(path, 'zones'), { max: LIMITS.zones });
  }
  const seen = new Set<string>();
  zones.forEach((zone: unknown, index) => {
    const here = join(path, `zones[${String(index)}]`);
    if (!isRecord(zone)) return issues.invalid(here, 'object');
    onlyKeys(
      zone,
      ['key', 'label', 'help', 'accepts', 'min', 'max', 'mode', 'default'],
      here,
      issues,
    );
    const key = zone['key'];
    if (typeof key !== 'string' || !KEY_PATTERN.test(key))
      issues.invalid(join(here, 'key'), 'key_format');
    else if (seen.has(key)) issues.invalid(join(here, 'key'), 'duplicate');
    else seen.add(key);
    checkLabel(zone['label'], join(here, 'label'), issues);
    checkHelp(zone['help'], join(here, 'help'), issues);
    const mode = zone['mode'] ?? 'open';
    if (typeof mode !== 'string' || !(ZONE_MODES as readonly string[]).includes(mode)) {
      return issues.invalid(join(here, 'mode'), 'zone_mode');
    }
    if (mode === 'fixed') {
      for (const extra of ['accepts', 'min', 'max', 'default']) {
        if (zone[extra] !== undefined) issues.invalid(join(here, extra), 'fixed_zone_config');
      }
      return;
    }
    checkAccepts(zone['accepts'], sections, join(here, 'accepts'), issues, 'SECTION_TYPE_UNKNOWN');
    for (const bound of ['min', 'max'] as const) {
      const value = zone[bound];
      if (
        value !== undefined &&
        (!Number.isInteger(value) ||
          (value as number) < 0 ||
          (value as number) > LIMITS.sectionsPerZone)
      ) {
        issues.invalid(join(here, bound), 'range', { min: 0, max: LIMITS.sectionsPerZone });
      }
    }
    if (
      typeof zone['min'] === 'number' &&
      typeof zone['max'] === 'number' &&
      zone['min'] > zone['max']
    ) {
      issues.invalid(join(here, 'min'), 'min_above_max');
    }
    if (zone['default'] !== undefined && !Array.isArray(zone['default'])) {
      issues.invalid(join(here, 'default'), 'array');
    }
  });
}

const failed = (issues: Issue[]): DefinitionsResult => ({
  valid: false,
  definitions: null,
  issues,
});

/** Fills the defaults that make equivalent definitions hash equally. */
function normalize(input: Json): Definitions {
  const copy = JSON.parse(JSON.stringify(input)) as Definitions;
  for (const block of Object.values(copy.blocks)) {
    block.fields ??= {};
    block.on_unavailable ??= 'hide_block';
  }
  for (const section of Object.values(copy.sections)) {
    section.fields ??= {};
    section.variants ??= [];
    section.hide_when_empty ??= false;
    section.default_layout ??= Object.keys(section.layouts)[0] as string;
  }
  for (const template of Object.values(copy.templates)) {
    for (const zone of template.zones) {
      zone.mode ??= 'open';
      if (zone.mode !== 'fixed') {
        zone.min ??= 0;
        zone.max ??= LIMITS.sectionsPerZone;
        zone.default ??= [];
      }
    }
  }
  return copy;
}

function defaultToNode(entry: ZoneDefaultSection): Json {
  return {
    type: entry.type,
    ...(entry.layout === undefined ? {} : { layout: entry.layout }),
    ...(entry.variant === undefined ? {} : { variant: entry.variant }),
    fields: entry.fields ?? {},
    slots: Object.fromEntries(
      Object.entries(entry.slots ?? {}).map(([slot, block]) => [
        slot,
        { type: block.type, fields: block.fields ?? {} },
      ]),
    ),
  };
}

/** §8.1: `default` sections must validate as documents (BR-F27-19 seeds layouts with them). */
function checkZoneDefaults(definitions: Definitions): Issue[] {
  const out: Issue[] = [];
  for (const [templateKey, template] of Object.entries(definitions.templates)) {
    template.zones.forEach((zone, index) => {
      if (zone.mode === 'fixed' || !zone.default?.length) return;
      const base = `templates.${templateKey}.zones[${String(index)}].default`;
      if (zone.default.length < (zone.min ?? 0) || zone.default.length > (zone.max ?? 30)) {
        out.push({ code: 'ZONE_LIMIT', path: base, details: { min: zone.min, max: zone.max } });
      }
      const result = validateDocument(
        { format: 1, zones: { [zone.key]: zone.default.map(defaultToNode) } },
        definitions,
        { templateKey, phase: 'write', skipTargetCheck: true },
      );
      for (const issue of result.issues) {
        out.push({ ...issue, path: issue.path.replace(/^zones\.[a-z0-9_]+/, base) });
      }
    });
  }
  return out;
}

/** Full check of a pushed definition set: shape, limits, cross references and zone defaults. */
export function validateDefinitions(input: unknown): DefinitionsResult {
  const issues = new Issues();
  if (!isRecord(input))
    return failed([{ code: 'INVALID', path: '', details: { reason: 'object' } }]);
  if (Buffer.byteLength(JSON.stringify(input)) > LIMITS.definitionsBytes) {
    return failed([
      { code: 'PAYLOAD_TOO_LARGE', path: '', details: { max_bytes: LIMITS.definitionsBytes } },
    ]);
  }
  onlyKeys(input, ['format', 'blocks', 'sections', 'templates'], '', issues);
  if (input['format'] !== 1) issues.invalid('format', 'format_unsupported', { supported: [1] });
  const collections: Record<'blocks' | 'sections' | 'templates', Json> = {
    blocks: {},
    sections: {},
    templates: {},
  };
  const limits = {
    blocks: LIMITS.blocks,
    sections: LIMITS.sections,
    templates: LIMITS.templates,
  };
  for (const name of ['blocks', 'sections', 'templates'] as const) {
    const value = input[name];
    if (!isRecord(value)) {
      issues.add(value === undefined ? 'REQUIRED' : 'INVALID', name);
      continue;
    }
    collections[name] = value;
    if (Object.keys(value).length > limits[name]) {
      issues.add('TOO_MANY_ITEMS', name, { max: limits[name] });
    }
    for (const key of Object.keys(value)) {
      if (!KEY_PATTERN.test(key)) issues.invalid(join(name, key), 'key_format');
    }
  }
  const blockKeys = new Set(Object.keys(collections.blocks));
  const sectionKeys = new Set(Object.keys(collections.sections));

  for (const [key, raw] of Object.entries(collections.blocks)) {
    const path = join('blocks', key);
    if (!isRecord(raw)) {
      issues.invalid(path, 'object');
      continue;
    }
    onlyKeys(raw, ['label', 'help', 'fields', 'on_unavailable', 'deprecated'], path, issues);
    checkLabel(raw['label'], join(path, 'label'), issues);
    checkHelp(raw['help'], join(path, 'help'), issues);
    checkFieldSpecs(raw['fields'], join(path, 'fields'), issues);
    if (
      raw['on_unavailable'] !== undefined &&
      !(ON_UNAVAILABLE as readonly unknown[]).includes(raw['on_unavailable'])
    ) {
      issues.invalid(join(path, 'on_unavailable'), 'on_unavailable');
    }
    if (raw['deprecated'] !== undefined && typeof raw['deprecated'] !== 'boolean') {
      issues.invalid(join(path, 'deprecated'), 'boolean');
    }
  }
  for (const [key, raw] of Object.entries(collections.sections)) {
    checkSection(raw, blockKeys, join('sections', key), issues);
  }
  for (const [key, raw] of Object.entries(collections.templates)) {
    checkTemplate(raw, sectionKeys, join('templates', key), issues);
  }
  if (issues.list.length > 0) return failed(issues.list);

  const definitions = normalize(input);
  const defaults = checkZoneDefaults(definitions);
  return defaults.length > 0 ? failed(defaults) : { valid: true, definitions, issues: [] };
}

/** sha256 of the canonical JSON of the normalized definitions (BR-F27-02). */
export function definitionsHash(definitions: Definitions): string {
  return sha256(canonicalJson(definitions));
}
