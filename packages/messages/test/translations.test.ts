import { readdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { extractFromRepo, validateText } from '../src/tooling.js';

// The shopper-language files in `translations/` (input of `ui_translation.import`): every key is
// a declared message and every text passes F26 §8.3 against it, so an import stores them all.

const here = dirname(fileURLToPath(import.meta.url));
const directory = resolve(here, '../translations');
const files = readdirSync(directory).filter((name) => name.endsWith('.json'));

describe('translations/', () => {
  const declared = new Map(
    extractFromRepo(resolve(here, '../../..')).messages.map((m) => [m.key, m]),
  );

  it.each(files)('%s matches the declared messages', (file) => {
    const locale = file.replace(/\.json$/, '');
    const entries = JSON.parse(readFileSync(resolve(directory, file), 'utf8')) as Record<
      string,
      string
    >;
    const problems: string[] = [];
    for (const [key, text] of Object.entries(entries)) {
      const message = declared.get(key);
      if (message === undefined) {
        problems.push(`${key}: not declared`);
        continue;
      }
      const result = validateText(
        { ...message, max_length: message.max_length ?? undefined },
        text,
        locale,
      );
      for (const issue of result.errors) problems.push(`${key}: ${issue.code} ${issue.message}`);
    }
    expect(problems).toEqual([]);
  });

  it('covers every hosted checkout message in each locale', () => {
    const keys = [...declared.keys()].filter((key) => key.startsWith('hosted_checkout.'));
    for (const file of files) {
      const entries = JSON.parse(readFileSync(resolve(directory, file), 'utf8')) as object;
      expect(
        keys.filter((key) => !(key in entries)),
        file,
      ).toEqual([]);
    }
  });
});
