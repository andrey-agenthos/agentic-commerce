import { createHash } from 'node:crypto';

/**
 * F02 §8.12 `build_diff`: what changed between two states of a resource, in the format the audit
 * log stores. Pure; the writer calls it with the `before`/`after` column maps a handler passes.
 */

export type FieldType = 'scalar' | 'jsonb' | 'array' | 'rich_text';

/** How a resource type is diffed. Fields not listed are scalars. */
export type AuditSchema = {
  /** `updated_at`, `version`, `*_cache`, search vectors: never part of a diff. */
  ignored?: readonly string[];
  /** Recorded as `{ redacted: true, changed: true }`, never with a value. */
  secret?: readonly string[];
  types?: Readonly<Record<string, FieldType>>;
};

/** Fields every resource carries and no diff should show. */
const ALWAYS_IGNORED = new Set([
  'updated_at',
  'updated_by_type',
  'updated_by_id',
  'version',
  'created_at',
  'created_by_type',
  'created_by_id',
]);

export const MAX_CHANGES_BYTES = 64 * 1024;
const MAX_VALUE_BYTES = 2 * 1024;
const EXCERPT = 200;

export type JsonPatchOperation =
  { op: 'add' | 'replace'; path: string; value: unknown } | { op: 'remove'; path: string };

function sha256Hex(value: unknown): string {
  return createHash('sha256')
    .update(typeof value === 'string' ? value : JSON.stringify(value))
    .digest('hex');
}

export function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a instanceof Date && b instanceof Date) return a.getTime() === b.getTime();
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  return keysA.every((key) =>
    deepEqual((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]),
  );
}

function escapePointer(segment: string): string {
  return segment.replaceAll('~', '~0').replaceAll('/', '~1');
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** RFC 6902 patch from `before` to `after`. Objects are diffed key by key; arrays are replaced whole. */
export function jsonPatch(before: unknown, after: unknown, path = ''): JsonPatchOperation[] {
  if (deepEqual(before, after)) return [];
  if (isPlainObject(before) && isPlainObject(after)) {
    const operations: JsonPatchOperation[] = [];
    for (const key of Object.keys(before)) {
      const child = `${path}/${escapePointer(key)}`;
      if (!(key in after)) operations.push({ op: 'remove', path: child });
      else operations.push(...jsonPatch(before[key], after[key], child));
    }
    for (const key of Object.keys(after)) {
      if (!(key in before)) {
        operations.push({ op: 'add', path: `${path}/${escapePointer(key)}`, value: after[key] });
      }
    }
    return operations;
  }
  return [{ op: 'replace', path, value: after }];
}

/** Cuts a value that would exceed 2 KB when serialized; strings keep their head. */
function truncate(value: unknown): unknown {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'string') {
    return Buffer.byteLength(value) > MAX_VALUE_BYTES
      ? `${value.slice(0, MAX_VALUE_BYTES / 2)}…`
      : value;
  }
  if (typeof value === 'object' && value !== null) {
    const text = JSON.stringify(value);
    if (Buffer.byteLength(text) > MAX_VALUE_BYTES) {
      return { truncated: true, sha256: sha256Hex(text) };
    }
  }
  return value;
}

function asList(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function setDifference(from: unknown[], minus: unknown[]): unknown[] {
  return from.filter((item) => !minus.some((other) => deepEqual(item, other)));
}

function fieldChange(type: FieldType, before: unknown, after: unknown): unknown {
  switch (type) {
    case 'jsonb':
      return { patch: jsonPatch(before ?? {}, after ?? {}) };
    case 'array':
      return {
        added: setDifference(asList(after), asList(before)),
        removed: setDifference(asList(before), asList(after)),
      };
    case 'rich_text': {
      const old = typeof before === 'string' ? before : '';
      const next = typeof after === 'string' ? after : '';
      return {
        old_hash: sha256Hex(old),
        new_hash: sha256Hex(next),
        old_excerpt: old.slice(0, EXCERPT),
        new_excerpt: next.slice(0, EXCERPT),
      };
    }
    case 'scalar':
      return { old: truncate(before ?? null), new: truncate(after ?? null) };
  }
}

/** Keeps the top-level keys of an oversized diff and replaces large values with their hash. */
function shrink(changes: Record<string, unknown>): Record<string, unknown> {
  if (Buffer.byteLength(JSON.stringify(changes)) <= MAX_CHANGES_BYTES) return changes;
  const shrunk: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(changes)) {
    const text = JSON.stringify(value);
    shrunk[key] =
      Buffer.byteLength(text) > 1024 ? { truncated: true, sha256: sha256Hex(text) } : value;
  }
  return shrunk;
}

function snapshot(state: Record<string, unknown>, schema: AuditSchema): Record<string, unknown> {
  const ignored = new Set(schema.ignored ?? []);
  const secret = new Set(schema.secret ?? []);
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(state)) {
    if (ALWAYS_IGNORED.has(key) || ignored.has(key)) continue;
    out[key] = secret.has(key) ? { redacted: true } : truncate(value);
  }
  return out;
}

/**
 * `null` for neither state. A create stores the full `after` as `{ created }`, a delete the full
 * `before` as `{ deleted }` (secrets redacted, each value cut to 2 KB, 64 KB in all); an update
 * stores one entry per changed field. A state without any difference gives `{}`.
 */
export function buildDiff(
  before: Record<string, unknown> | null | undefined,
  after: Record<string, unknown> | null | undefined,
  schema: AuditSchema = {},
): Record<string, unknown> | null {
  if (!before && !after) return null;
  if (!before && after) return shrink({ created: snapshot(after, schema) });
  if (before && !after) return shrink({ deleted: snapshot(before, schema) });
  const old = before ?? {};
  const next = after ?? {};
  const ignored = new Set(schema.ignored ?? []);
  const secret = new Set(schema.secret ?? []);
  const changes: Record<string, unknown> = {};
  for (const field of new Set([...Object.keys(old), ...Object.keys(next)])) {
    if (ALWAYS_IGNORED.has(field) || ignored.has(field)) continue;
    if (deepEqual(old[field], next[field])) continue;
    changes[field] = secret.has(field)
      ? { redacted: true, changed: true }
      : fieldChange(schema.types?.[field] ?? 'scalar', old[field], next[field]);
  }
  return shrink(changes);
}
