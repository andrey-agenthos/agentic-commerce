import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

it('schema/definitions.schema.json is what scripts/build-schema.mjs generates', () => {
  const file = new URL('../schema/definitions.schema.json', import.meta.url);
  const before = readFileSync(file, 'utf8');
  execFileSync('node', ['scripts/build-schema.mjs'], { cwd: new URL('..', import.meta.url) });
  expect(readFileSync(file, 'utf8')).toBe(before);
});
