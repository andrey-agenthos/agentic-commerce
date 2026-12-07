import { readFileSync } from 'node:fs';
import type { Definitions, Issue } from '../src/index.js';

// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- the caller names the fixture shape
export const load = <T>(name: string): T =>
  JSON.parse(readFileSync(new URL(`../fixtures/${name}.json`, import.meta.url), 'utf8')) as T;

export type PatchOp = { op: 'add' | 'replace' | 'remove'; path: string; value?: unknown };

/** The subset of RFC 6902 the fixtures use. */
export function applyPatch<T>(target: T, ops: readonly PatchOp[] = []): T {
  const root = structuredClone(target) as unknown;
  for (const op of ops) {
    const keys = op.path
      .split('/')
      .slice(1)
      .map((key) => key.replaceAll('~1', '/').replaceAll('~0', '~'));
    let parent = root as Record<string, unknown>;
    for (const key of keys.slice(0, -1)) parent = parent[key] as Record<string, unknown>;
    const last = keys.at(-1) as string;
    if (Array.isArray(parent)) {
      const index = Number(last);
      if (op.op === 'remove') parent.splice(index, 1);
      else if (op.op === 'add') parent.splice(index, 0, op.value);
      else parent[index] = op.value;
    } else if (op.op === 'remove') Reflect.deleteProperty(parent, last);
    else parent[last] = op.value;
  }
  return root as T;
}

export const shop = (): Definitions => load<Definitions>('shop.definitions');

/** Order-insensitive comparison of {code, path} lists. */
export const keyed = (issues: readonly Pick<Issue, 'code' | 'path'>[]): string[] =>
  issues.map((issue) => `${issue.code} @ ${issue.path}`).sort();
