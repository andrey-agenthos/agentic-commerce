import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { expect, it } from 'vitest';

it('schema/definitions.schema.json is what scripts/build-schema.mjs generates', () => {
  const file = new URL('../schema/definitions.schema.json', import.meta.url);
  const before = readFileSync(file, 'utf8');
  const parsed = JSON.parse(before) as unknown;
  execFileSync('node', ['scripts/build-schema.mjs'], { cwd: new URL('..', import.meta.url) });
  expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual(parsed);
  // The script rewrites unformatted JSON; put the committed (prettier) form back.
  writeFileSync(file, before);
});
