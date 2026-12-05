import tsParser from '@typescript-eslint/parser';
import { Linter } from 'eslint';
import { describe, expect, it } from 'vitest';
import { messagesLint } from '../src/eslint/index.js';

function lint(code: string, filename = 'apps/admin/src/orders/page.tsx') {
  const linter = new Linter({ configType: 'flat' });
  return linter.verify(
    code,
    [
      {
        files: ['**/*.tsx', '**/*.ts'],
        languageOptions: { parser: tsParser, parserOptions: { ecmaFeatures: { jsx: true } } },
        ...(messagesLint as unknown as Linter.Config),
      },
    ],
    filename,
  );
}
const ids = (code: string) => lint(code).map((m) => `${m.ruleId ?? 'parse'}@${String(m.line)}`);

describe('messages/no-literal-text', () => {
  it('AC-F26-10: <Button>Save</Button> fails with file and line', () => {
    const messages = lint('const a = 1;\nexport const x = <Button>Save</Button>;\n');
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatchObject({ ruleId: 'messages/no-literal-text', line: 2 });
  });

  it('reports text children, expression strings and text attributes', () => {
    expect(ids('const x = <p>Hello {name}</p>;')).toEqual(['messages/no-literal-text@1']);
    expect(ids("const x = <p>{'Hello'}</p>;")).toEqual(['messages/no-literal-text@1']);
    expect(ids('const x = <p>{`Hello`}</p>;')).toEqual(['messages/no-literal-text@1']);
    expect(ids('const x = <input placeholder="Search" />;')).toEqual([
      'messages/no-literal-text@1',
    ]);
    expect(ids("const x = <img alt={'Logo'} />;")).toEqual(['messages/no-literal-text@1']);
    expect(ids("toast('Saved');")).toEqual(['messages/no-literal-text@1']);
  });

  it('allows messages, ids, classes, punctuation and numbers', () => {
    const ok = `
const x = (
  <div className="flex gap-2" data-testid="save" id="a">
    <Button>{t(save)}</Button>
    <span>/</span>
    <span>{'—'}</span>
    <span>{42}</span>
    <input type="text" name="email" placeholder={t(placeholder)} />
    <a href="https://example.com" title={t(title)} />
  </div>
);`;
    expect(lint(ok)).toEqual([]);
  });
});

describe('messages/no-manual-format', () => {
  it('reports hand formatting', () => {
    expect(ids('const a = n.toLocaleString();')).toEqual(['messages/no-manual-format@1']);
    expect(ids('const a = d.toLocaleDateString("de");')).toEqual(['messages/no-manual-format@1']);
    expect(ids('const a = price.toFixed(2);')).toEqual(['messages/no-manual-format@1']);
    expect(ids("const f = new Intl.NumberFormat('pl');")).toEqual(['messages/no-manual-format@1']);
  });
  it('allows the rest', () => {
    expect(
      lint('const a = n.toString(); const p = Intl.PluralRules; const b = new Map();'),
    ).toEqual([]);
  });
});

describe('messages/no-message-concat', () => {
  it('reports + and templates around message calls', () => {
    expect(ids("const a = t(hello) + ' ' + name;")).toEqual(['messages/no-message-concat@1']);
    expect(ids('const a = name + t(hello);')).toEqual(['messages/no-message-concat@1']);
    expect(ids('const a = `${t(hello)}, ${name}`;')).toEqual(['messages/no-message-concat@1']);
    expect(ids('const a = i18n.formatMessage(x) + 1;')).toEqual(['messages/no-message-concat@1']);
  });
  it('allows other additions and templates', () => {
    expect(lint('const a = 1 + 2; const b = `${name}`; const c = t(hello);')).toEqual([]);
  });
});
