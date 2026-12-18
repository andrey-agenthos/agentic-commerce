import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { checkExtraction, extractFromRepo, extractFromSource } from '../src/tooling.js';

const ADMIN = 'apps/admin/src/features/orders/messages.ts';
const run = (sources: Record<string, string>) => {
  const parts = Object.entries(sources).map(([file, text]) => extractFromSource(file, text));
  return {
    messages: parts.flatMap((p) => p.messages),
    references: parts.flatMap((p) => p.references),
    issues: parts.flatMap((p) => p.issues),
    identifiers: new Map(parts.flatMap((p) => [...p.identifiers])),
    indexed: new Set(parts.flatMap((p) => [...p.indexed])),
  };
};
const codes = (sources: Record<string, string>) =>
  checkExtraction(run(sources)).map((d) => `${d.severity}:${d.code}`);

describe('the dashboard stand-in defineMessage', () => {
  it('is extracted from any relative import that resolves to shared/i18n', () => {
    for (const spec of [
      '../../shared/i18n',
      '../../shared/i18n/messages',
      '../../shared/i18n/index.js',
    ]) {
      const r = extractFromSource(
        ADMIN,
        `import { defineMessage } from '${spec}';
export const a = defineMessage({ key: 'orders.list.title', source: 'Orders' });`,
      );
      expect(r.issues).toEqual([]);
      expect(r.messages).toHaveLength(1);
      expect(r.messages[0]).toMatchObject({ key: 'orders.list.title', legacy: true });
    }
    // another module of the same name is not the message helper
    const other = extractFromSource(
      ADMIN,
      `import { defineMessage } from '../../shared/other';
defineMessage({ key: 'orders.list.title', source: 'Orders' });`,
    );
    expect(other.messages).toHaveLength(0);
  });

  it('reads key-prefix helpers, with a template prefix, a bare key and a shorthand key', () => {
    const r = extractFromSource(
      ADMIN,
      `import { defineMessage } from '../../shared/i18n';
const m = (key: string, source: string) => defineMessage({ key: \`orders.list.\${key}\`, source });
const bare = (key: string, source: string): string => defineMessage({ key, source });
export const messages = { title: m('title', 'Orders'), back: bare('orders.detail.back', 'Back') };`,
    );
    expect(r.issues).toEqual([]);
    expect(r.messages.map((x) => x.key)).toEqual(['orders.list.title', 'orders.detail.back']);
    expect(r.messages.map((x) => x.identifier)).toEqual(['title', 'back']);
  });

  it('rejects a helper call whose arguments are not literals', () => {
    const r = extractFromSource(
      ADMIN,
      `import { defineMessage } from '../../shared/i18n';
const m = (key: string, source: string) => defineMessage({ key: \`orders.list.\${key}\`, source });
const x = 'a';
export const t = m(x, 'Orders');`,
    );
    expect(r.messages).toHaveLength(0);
    expect(r.issues).toHaveLength(1);
  });

  it('checks key shape, namespaces and ICU, but not translator context', () => {
    const decl = (key: string, source = 'Orders') =>
      `import { defineMessage } from '../../shared/i18n';\nexport const a = defineMessage({ key: '${key}', source: '${source}' });\nvoid a;`;
    expect(codes({ [ADMIN]: decl('orders.list.title') })).toEqual([
      'warning:MESSAGE_CONTEXT_MISSING',
    ]);
    expect(codes({ [ADMIN]: decl('Orders.List') })).toContain('error:KEY_INVALID');
    expect(codes({ [ADMIN]: decl('nowhere.list.title') })).toContain('error:NAMESPACE_UNKNOWN');
    expect(codes({ [ADMIN]: decl('orders.list.title', 'Hello {name') })).toContain(
      'error:ICU_SYNTAX_ERROR',
    );
    // placeholders are inferred from the source for stand-in declarations
    expect(
      codes({
        [ADMIN]: decl('orders.list.count', '{count, plural, one {# order} other {# orders}}'),
      }),
    ).not.toContain('error:PLACEHOLDER_UNDECLARED');
  });

  it('tolerates only the listed legacy namespaces and short keys, with one summary warning', () => {
    const out = codes({
      [ADMIN]: `import { defineMessage } from '../../shared/i18n';
export const a = defineMessage({ key: 'taxes.title', source: 'Taxes' });
export const b = defineMessage({ key: 'shell.home', source: 'Home' });
void a; void b;`,
    });
    expect(out).toContain('warning:KEY_LEGACY_SHAPE');
    expect(out.filter((c) => c.startsWith('error'))).toEqual([]);
  });

  it('finds duplicate keys across helpers and direct declarations', () => {
    const out = codes({
      [ADMIN]: `import { defineMessage } from '../../shared/i18n';
const m = (key: string, source: string) => defineMessage({ key: \`orders.list.\${key}\`, source });
export const a = m('title', 'Orders');
export const b = defineMessage({ key: 'orders.list.title', source: 'Orders again' });
void a; void b;`,
    });
    expect(out).toContain('error:KEY_DUPLICATE');
  });

  it('reports unused properties, unless the object is indexed or enumerated', () => {
    const file = (use: string) => ({
      [ADMIN]: `import { defineMessage } from '../../shared/i18n';
export const ops = {
  eq: defineMessage({ key: 'orders.ops.eq', source: 'is' }),
  neq: defineMessage({ key: 'orders.ops.neq', source: 'is not' }),
};
${use}`,
    });
    expect(codes(file(''))).toContain('warning:KEY_UNUSED');
    expect(codes(file('export const f = (k: string) => ops[k];'))).not.toContain(
      'warning:KEY_UNUSED',
    );
    expect(codes(file('export const all = Object.values(ops);'))).not.toContain(
      'warning:KEY_UNUSED',
    );
  });

  it('keeps stand-in declarations out of the sync payload requirements: package ones still need context', () => {
    const r = extractFromSource(
      'apps/api/src/x.ts',
      `import { defineMessage } from '@commerce/messages';
export const a = defineMessage({ key: 'orders.list.title', source: 'Orders' });`,
    );
    expect(r.messages).toHaveLength(0);
    expect(r.issues[0]?.message).toMatch(/description/);
  });
});

// Parses every source file of the repository (about 2 300 messages in apps/admin alone), the
// same work as `pnpm messages:check`. It is CPU-bound: about 5 s alone, 15-35 s while turbo runs
// the other packages' tests and builds beside it, so the default 5 s limit failed `pnpm check`
// under load without anything being wrong. The limit below bounds a hang, not the speed.
const REPOSITORY_SCAN_TIMEOUT_MS = 120_000;

describe('this repository', () => {
  it(
    'declares every dashboard message the app renders, with no errors',
    { timeout: REPOSITORY_SCAN_TIMEOUT_MS },
    () => {
      const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
      const extraction = extractFromRepo(root);
      // The checker once missed every message of apps/admin (161 found, about 2 300 declared).
      expect(extraction.messages.filter((m) => m.legacy).length).toBeGreaterThan(1000);
      expect(
        extraction.messages.filter((m) => m.file.startsWith('apps/admin/')).length,
      ).toBeGreaterThan(1000);
      const errors = checkExtraction(extraction).filter((d) => d.severity === 'error');
      expect(errors).toEqual([]);
    },
  );
});
