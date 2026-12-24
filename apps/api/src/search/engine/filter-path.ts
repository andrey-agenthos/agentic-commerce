import type { FilterNode, FilterValue } from './contract.js';

// The §8.12 filter AST as one SQL/JSON path predicate over the document (Postgres `jsonb_path_exists`
// in lax mode, so arrays along a path are unwrapped: `categories.path_ids` matches any element).
// `nested` keeps its children on one element of the array, which is what BR-F22-010 needs for
// variants. Values travel as path variables, never as text in the path.

// Attribute slugs carry hyphens (`attributes.screen-size.ids`); every segment is quoted.
const SEGMENT = /^[a-z_][a-z0-9_-]*$/i;

export class FilterPathError extends Error {}

export type CompiledPath = { path: string; vars: Record<string, FilterValue> };

function segments(path: string): string {
  const parts = path.split('.');
  for (const part of parts) {
    if (!SEGMENT.test(part)) throw new FilterPathError(`Bad document path: ${path}`);
  }
  return parts.map((part) => `."${part}"`).join('');
}

/** `base` is `$` at the top and `@` inside a nested element. */
function compile(node: FilterNode, base: string, vars: Record<string, FilterValue>): string {
  const bind = (value: FilterValue) => {
    const name = `v${String(Object.keys(vars).length)}`;
    vars[name] = value;
    return `$${name}`;
  };
  if ('and' in node) {
    if (node.and.length === 0) return 'true';
    return `(${node.and.map((child) => compile(child, base, vars)).join(' && ')})`;
  }
  if ('or' in node) {
    if (node.or.length === 0) return 'false';
    return `(${node.or.map((child) => compile(child, base, vars)).join(' || ')})`;
  }
  if ('not' in node) return `!(${compile(node.not, base, vars)})`;
  if ('term' in node) {
    return `exists(${base}${segments(node.term.path)} ? (@ == ${bind(node.term.value)}))`;
  }
  if ('terms' in node) {
    if (node.terms.values.length === 0) return 'false';
    const any = node.terms.values.map((value) => `@ == ${bind(value)}`).join(' || ');
    return `exists(${base}${segments(node.terms.path)} ? (${any}))`;
  }
  if ('range' in node) {
    const { path, ...bounds } = node.range;
    const checks: string[] = [];
    if (bounds.gte !== undefined) checks.push(`@ >= ${bind(bounds.gte)}`);
    if (bounds.gt !== undefined) checks.push(`@ > ${bind(bounds.gt)}`);
    if (bounds.lte !== undefined) checks.push(`@ <= ${bind(bounds.lte)}`);
    if (bounds.lt !== undefined) checks.push(`@ < ${bind(bounds.lt)}`);
    if (checks.length === 0) return `exists(${base}${segments(path)})`;
    return `exists(${base}${segments(path)} ? (${checks.join(' && ')}))`;
  }
  if ('exists' in node) return `exists(${base}${segments(node.exists.path)} ? (@ != null))`;
  return `exists(${base}${segments(node.nested.path)}[*] ? (${compile(node.nested.filter, '@', vars)}))`;
}

/** The whole filter as `$ ? (<predicate>)` plus its variables. */
export function filterPath(node: FilterNode): CompiledPath {
  const vars: Record<string, FilterValue> = {};
  const predicate = compile(node, '$', vars);
  return { path: `$ ? (${predicate})`, vars };
}

/** Paths of the variant elements matching every `nested` node on `variants` in an AND tree. */
export function variantPath(
  node: FilterNode | undefined,
  nestedPath = 'variants',
): CompiledPath | null {
  const parts: FilterNode[] = [];
  const walk = (current: FilterNode) => {
    if ('and' in current) current.and.forEach(walk);
    else if ('nested' in current && current.nested.path === nestedPath)
      parts.push(current.nested.filter);
  };
  if (node) walk(node);
  if (parts.length === 0) return null;
  const vars: Record<string, FilterValue> = {};
  const predicate = compile({ and: parts }, '@', vars);
  return { path: `$${segments(nestedPath)}[*] ? (${predicate})."id"`, vars };
}
