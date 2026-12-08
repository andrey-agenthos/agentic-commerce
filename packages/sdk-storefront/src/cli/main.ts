#!/usr/bin/env node
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import type { DefinitionSet } from '../define.js';
import { checkDefinitions, pushDefinitions, type ApiOptions } from './layouts.js';

// `layouts check|push --definitions <module> [--client web] [--api-url …] [--allow-breaking]`.
// The module exports the definition set as `definitions` (or default). The API key comes from
// COMMERCE_LAYOUTS_API_KEY, never from an argument; the URL from --api-url or COMMERCE_API_URL.
// Without an API, `check` validates locally only.

const USAGE =
  'usage: layouts <check|push> --definitions <module> [--client <key>] [--api-url <url>] [--allow-breaking]';

async function main(argv: string[]): Promise<number> {
  const { positionals, values } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      definitions: { type: 'string' },
      client: { type: 'string', default: 'web' },
      'api-url': { type: 'string' },
      'allow-breaking': { type: 'boolean', default: false },
    },
  });
  const command = positionals[0];
  if ((command !== 'check' && command !== 'push') || values.definitions === undefined) {
    console.error(USAGE);
    return 2;
  }
  const loaded = (await import(pathToFileURL(resolve(values.definitions)).href)) as {
    definitions?: DefinitionSet;
    default?: DefinitionSet;
  };
  const definitions = loaded.definitions ?? loaded.default;
  if (!definitions) {
    console.error(`${values.definitions} exports no definition set`);
    return 2;
  }
  const apiUrl = values['api-url'] ?? process.env['COMMERCE_API_URL'];
  const apiKey = process.env['COMMERCE_LAYOUTS_API_KEY'];
  const api: ApiOptions | undefined =
    apiUrl && apiKey
      ? {
          apiUrl,
          apiKey,
          client: values.client,
          source: {
            ...(process.env['GITHUB_SHA'] ? { git_sha: process.env['GITHUB_SHA'] } : {}),
            ...(process.env['GITHUB_REF_NAME'] ? { branch: process.env['GITHUB_REF_NAME'] } : {}),
          },
        }
      : undefined;
  const allowBreaking = values['allow-breaking'];
  if (command === 'push') {
    if (!api) {
      console.error('push needs --api-url (or COMMERCE_API_URL) and COMMERCE_LAYOUTS_API_KEY');
      return 2;
    }
    const pushed = await pushDefinitions(definitions, api, { allowBreaking });
    for (const line of pushed.messages) console.log(line);
    if (!pushed.ok) return 1;
    console.log(
      pushed.unchanged
        ? `unchanged: version ${String(pushed.version?.number)}`
        : `pushed version ${String(pushed.version?.number)}`,
    );
    return 0;
  }
  const checked = await checkDefinitions(definitions, { ...(api ? { api } : {}), allowBreaking });
  for (const line of checked.messages) console.log(line);
  console.log(
    checked.ok
      ? `definitions ok${api ? '' : ' (validated locally; no API given)'}`
      : 'definitions check failed',
  );
  return checked.ok ? 0 : 1;
}

main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  },
);
