import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { checkExtraction, type CheckOptions, type Diagnostic } from './check.js';
import { extractFromRepo } from './extract.js';

const USAGE = `usage: commerce-messages <check|extract> [--root <dir>] [--out <file>] [--version <v>] [--strict-required]

  check     validate every message declaration and key reference under apps/*/src and packages/*/src
  extract   run check, then write the extraction payload (input of ui_message.sync_from_source)`;

async function requiredKeys(root: string): Promise<CheckOptions['required']> {
  // F26 §8.8 item 5: every standard error code has a label. Skipped when contracts is not built.
  try {
    const contracts = (await import(resolve(root, 'packages/contracts/dist/index.js'))) as {
      STANDARD_ERROR_CODES?: Record<string, unknown>;
    };
    if (contracts.STANDARD_ERROR_CODES) {
      return [
        {
          rule: '8.8 item 5, error codes',
          keys: Object.keys(contracts.STANDARD_ERROR_CODES).map((code) => `errors.${code}`),
        },
      ];
    }
  } catch {
    // not built
  }
  return [];
}

function print(diagnostics: readonly Diagnostic[]): void {
  for (const d of diagnostics) {
    const where = d.line > 0 ? `${d.file}:${String(d.line)}` : d.file;
    console.error(`${where}  ${d.severity} ${d.code}  ${d.message}`);
  }
}

async function main(): Promise<number> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      root: { type: 'string', default: process.cwd() },
      out: { type: 'string' },
      version: { type: 'string' },
      'strict-required': { type: 'boolean', default: false },
    },
  });
  const command = positionals[0];
  if (command !== 'check' && command !== 'extract') {
    console.error(USAGE);
    return 2;
  }
  const root = resolve(values.root);
  const extraction = extractFromRepo(root);
  const required = await requiredKeys(root);
  const diagnostics = checkExtraction(extraction, {
    ...(required ? { required } : {}),
    strictRequired: values['strict-required'],
  });
  print(diagnostics);
  const errors = diagnostics.filter((d) => d.severity === 'error').length;
  const warnings = diagnostics.length - errors;
  console.error(
    `${String(extraction.messages.length)} messages, ${String(errors)} errors, ${String(warnings)} warnings`,
  );
  if (errors > 0) return 1;

  if (command === 'extract') {
    const out = values.out;
    if (out === undefined) {
      console.error('extract needs --out <file>');
      return 2;
    }
    // Stand-in declarations have no translator context yet, so they are not synced (F26 §5.3).
    const messages = extraction.messages
      .filter((m) => !m.legacy)
      .sort((a, b) => a.key.localeCompare(b.key, 'en'))
      .map((m) => ({
        ...Object.fromEntries(
          Object.entries(m).filter(
            ([name]) => !['identifier', 'file', 'line', 'legacy'].includes(name),
          ),
        ),
        declared_at: `${m.file}:${String(m.line)}`,
      }));
    mkdirSync(dirname(resolve(out)), { recursive: true });
    writeFileSync(
      resolve(out),
      `${JSON.stringify({ version: values.version ?? null, messages }, null, 2)}\n`,
    );
    console.error(`wrote ${out}`);
  }
  return 0;
}

process.exitCode = await main();
