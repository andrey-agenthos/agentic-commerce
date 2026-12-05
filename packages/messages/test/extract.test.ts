import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { checkExtraction, extractFromRepo, extractFromSource } from '../src/tooling.js';

const header = "import { defineMessage, messageKey } from '@commerce/messages';\n";

describe('extractFromSource', () => {
  it('reads a static declaration with its location and hash', () => {
    const r = extractFromSource(
      'apps/admin/src/orders/messages.ts',
      `${header}export const refund = defineMessage({
  key: 'orders.detail.refund_button',
  source: 'Refund',
  description: 'Button on the order page that opens the refund dialog.',
  ui_element: 'button',
  max_length: 20,
  override: 'org',
});`,
    );
    expect(r.issues).toEqual([]);
    expect(r.messages).toHaveLength(1);
    expect(r.messages[0]).toMatchObject({
      key: 'orders.detail.refund_button',
      namespace: 'orders',
      source_text: 'Refund',
      max_length: 20,
      is_overridable: true,
      override_scope: 'org',
      line: 2,
      identifier: 'refund',
    });
    expect(r.messages[0]?.source_hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('follows renamed imports and ignores other functions with the same name', () => {
    const renamed = extractFromSource(
      'a.ts',
      `import { defineMessage as dm } from '@commerce/messages';
dm({ key: 'orders.a.b', source: 'x', description: 'Some description', ui_element: 'other' });`,
    );
    expect(renamed.messages).toHaveLength(1);
    const other = extractFromSource('b.ts', `defineMessage({ key: 'orders.a.b' });`);
    expect(other.messages).toHaveLength(0);
    expect(other.issues).toHaveLength(0);
  });

  it('rejects non-static declarations and computed keys', () => {
    const r = extractFromSource(
      'a.ts',
      `${header}const k = 'orders.a.b';
defineMessage({ key: k, source: 'x', description: 'Some description', ui_element: 'other' });
defineMessage({ ...base });
messageKey(\`orders.\${x}\`);`,
    );
    expect(r.issues.map((i) => i.line)).toEqual([3, 4, 5]);
    expect(r.messages).toHaveLength(0);
  });

  it('collects key references', () => {
    const r = extractFromSource('a.ts', `${header}const code = messageKey('errors.NOT_FOUND');`);
    expect(r.references).toEqual([{ key: 'errors.NOT_FOUND', file: 'a.ts', line: 2 }]);
  });
});

const decl = (key: string, name: string) =>
  `export const ${name} = defineMessage({ key: '${key}', source: 'Save', description: 'Save button of a form.', ui_element: 'button', max_length: 10 });\n`;

function repo(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), 'messages-'));
  for (const [path, text] of Object.entries(files)) {
    const full = join(root, path);
    mkdirSync(join(full, '..'), { recursive: true });
    writeFileSync(full, text);
  }
  return root;
}

describe('checkExtraction (F26 §8.8 items 3 to 5)', () => {
  it('passes a clean repository and skips tests and node_modules', () => {
    const root = repo({
      'apps/admin/src/messages.ts': header + decl('orders.form.save', 'save'),
      'apps/admin/src/page.ts': "import { save } from './messages.js';\nconsole.log(save);\n",
      'apps/admin/test/messages.ts': header + decl('orders.form.save', 'dup'),
      'packages/x/src/node_modules/y/index.ts': header + decl('orders.form.save', 'dup2'),
    });
    const d = checkExtraction(extractFromRepo(root));
    expect(d).toEqual([]);
  });

  it('reports duplicates, unknown references, invalid sources and unused keys', () => {
    const root = repo({
      'apps/admin/src/a.ts':
        header + decl('orders.form.save', 'save') + decl('orders.form.unused', 'unused'),
      'apps/admin/src/b.ts':
        header + decl('orders.form.save', 'save2') + "messageKey('orders.form.missing');\n",
      'apps/admin/src/c.ts':
        header +
        "defineMessage({ key: 'orders.form.bad', source: 'x {', description: 'short', ui_element: 'other' });\n",
    });
    const d = checkExtraction(extractFromRepo(root));
    const byCode = (c: string) => d.filter((x) => x.code === c);
    expect(byCode('KEY_DUPLICATE')).toHaveLength(1);
    expect(byCode('KEY_UNKNOWN')[0]).toMatchObject({
      file: 'apps/admin/src/b.ts',
      severity: 'error',
    });
    expect(byCode('ICU_SYNTAX_ERROR')).toHaveLength(1);
    expect(byCode('DESCRIPTION_TOO_SHORT')).toHaveLength(1);
    expect(byCode('KEY_UNUSED').map((x) => x.message)).toEqual(
      expect.arrayContaining([expect.stringContaining('orders.form.unused')]),
    );
    expect(byCode('KEY_UNUSED')[0]?.severity).toBe('warning');
  });

  it('requires labels: warning by default, error when strict', () => {
    const extraction = extractFromRepo(repo({ 'apps/a/src/x.ts': 'export {};\n' }));
    const required = [{ rule: 'error codes', keys: ['errors.NOT_FOUND', 'errors.GONE'] }];
    expect(checkExtraction(extraction, { required })).toMatchObject([
      {
        severity: 'warning',
        code: 'KEY_REQUIRED_MISSING',
        message: expect.stringContaining('2 required keys') as string,
      },
    ]);
    expect(checkExtraction(extraction, { required, strictRequired: true })[0]?.severity).toBe(
      'error',
    );
  });
});
