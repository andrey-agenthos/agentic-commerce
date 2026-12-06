import { readdirSync, readFileSync, statSync } from 'node:fs';
import { posix, join, relative, sep } from 'node:path';
import ts from 'typescript';
import { sourceHash } from './hash.js';
import { namespaceOf } from './key.js';
import type { OverrideScope, PlaceholderSpec } from './types.js';

const PACKAGE = '@commerce/messages';

/**
 * The dashboard's stand-in for the package (`apps/admin/src/shared/i18n`, F25) has the same
 * `defineMessage` shape, so its declarations are extracted like the package's own until each
 * module moves over. Matched by the resolved path, whatever the relative import looks like.
 */
const LOCAL_DEFINITION_MODULES = new Set([
  'apps/admin/src/shared/i18n',
  'apps/admin/src/shared/i18n/index',
  'apps/admin/src/shared/i18n/messages',
]);

/** `package` for `@commerce/messages`, `local` for the dashboard stand-in, `null` for any other module. */
function messagesModuleKind(file: string, specifier: string): 'package' | 'local' | null {
  if (specifier === PACKAGE) return 'package';
  if (!specifier.startsWith('.')) return null;
  const resolved = posix.normalize(posix.join(posix.dirname(file.split(sep).join('/')), specifier));
  return LOCAL_DEFINITION_MODULES.has(resolved.replace(/\.[cm]?[jt]sx?$/, '')) ? 'local' : null;
}

/**
 * A one-line helper that fixes the key prefix of a file, `const m = (key: string, source: string) =>
 * defineMessage({ key: `products.${key}`, source })`, so `m('title', 'Products')` declares
 * `products.title`. The call sites are read like `defineMessage` calls.
 */
interface Wrapper {
  prefix: string;
  legacy: boolean;
}

/** One row for `ui_message` (F26 §5.3) plus where it was declared. */
export interface ExtractedMessage {
  key: string;
  namespace: string;
  source_text: string;
  source_hash: string;
  description: string;
  placeholders: PlaceholderSpec[];
  allowed_tags: string[];
  max_length: number | null;
  ui_element: string;
  is_overridable: boolean;
  override_scope: OverrideScope;
  file: string;
  line: number;
  /** The variable or property the descriptor is assigned to, for unused detection. */
  identifier: string | null;
  /**
   * Declared through the dashboard stand-in (`apps/admin/src/shared/i18n`), which has no
   * description, `ui_element` or placeholder list yet. Key, namespace and ICU syntax are checked;
   * the translator context is checked once the module moves to `@commerce/messages`.
   */
  legacy: boolean;
  /** Names of the variables and properties the declaration is nested in, innermost first. */
  containers: string[];
}

export interface ExtractionIssue {
  file: string;
  line: number;
  message: string;
}

export interface KeyReference {
  key: string;
  file: string;
  line: number;
}

export interface FileExtraction {
  messages: ExtractedMessage[];
  references: KeyReference[];
  issues: ExtractionIssue[];
  /** Every identifier in the file with its occurrence count, for unused detection. */
  identifiers: Map<string, number>;
  /** Names that are indexed (`x[key]`) or enumerated (`Object.values(x)`): what they hold is used dynamically. */
  indexed: Set<string>;
}

class NotStatic extends Error {}

function literal(node: ts.Expression): unknown {
  if (ts.isStringLiteralLike(node)) return node.text;
  if (ts.isNumericLiteral(node)) return Number(node.text);
  if (node.kind === ts.SyntaxKind.TrueKeyword) return true;
  if (node.kind === ts.SyntaxKind.FalseKeyword) return false;
  if (
    ts.isPrefixUnaryExpression(node) &&
    node.operator === ts.SyntaxKind.MinusToken &&
    ts.isNumericLiteral(node.operand)
  ) {
    return -Number(node.operand.text);
  }
  if (
    ts.isParenthesizedExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isSatisfiesExpression(node)
  ) {
    return literal(node.expression);
  }
  if (ts.isArrayLiteralExpression(node)) return node.elements.map((e) => literal(e));
  if (ts.isObjectLiteralExpression(node)) {
    const out: Record<string, unknown> = {};
    for (const prop of node.properties) {
      if (!ts.isPropertyAssignment(prop))
        throw new NotStatic('spread, method or shorthand property');
      const name = prop.name;
      if (!ts.isIdentifier(name) && !ts.isStringLiteralLike(name))
        throw new NotStatic('computed property name');
      out[name.text] = literal(prop.initializer);
    }
    return out;
  }
  throw new NotStatic(`"${node.getText()}" is not a literal`);
}

/** Extracts the declarations and key references of one source file, without running it. */
export function extractFromSource(file: string, text: string): FileExtraction {
  const sf = ts.createSourceFile(
    file,
    text,
    ts.ScriptTarget.Latest,
    true,
    file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const result: FileExtraction = {
    messages: [],
    references: [],
    issues: [],
    identifiers: new Map(),
    indexed: new Set(),
  };
  const lineOf = (node: ts.Node) => sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
  const issue = (node: ts.Node, message: string) =>
    result.issues.push({ file, line: lineOf(node), message });

  // Local names under which the declaration helpers are imported from the package.
  const defineNames = new Map<string, boolean>();
  const referenceNames = new Set<string>();
  for (const stmt of sf.statements) {
    if (!ts.isImportDeclaration(stmt) || !ts.isStringLiteral(stmt.moduleSpecifier)) continue;
    const kind = messagesModuleKind(file, stmt.moduleSpecifier.text);
    if (kind === null) continue;
    const bindings = stmt.importClause?.namedBindings;
    if (!bindings || !ts.isNamedImports(bindings)) continue;
    for (const el of bindings.elements) {
      const imported = (el.propertyName ?? el.name).text;
      if (imported === 'defineMessage') defineNames.set(el.name.text, kind === 'local');
      if (imported === 'messageKey') referenceNames.add(el.name.text);
    }
  }

  const wrappers = new Map<string, Wrapper>();
  /** The `defineMessage` call inside a wrapper declares nothing itself. */
  const wrapperBodies = new Set<ts.Node>();

  const findWrapper = (decl: ts.VariableDeclaration) => {
    const fn = decl.initializer;
    if (!ts.isIdentifier(decl.name) || !fn || !ts.isArrowFunction(fn)) return;
    const [keyParam, sourceParam] = fn.parameters.map((p) =>
      ts.isIdentifier(p.name) ? p.name.text : null,
    );
    if (fn.parameters.length !== 2 || !keyParam || !sourceParam) return;
    let body: ts.Node = fn.body;
    while (ts.isParenthesizedExpression(body)) body = body.expression;
    if (!ts.isCallExpression(body) || !ts.isIdentifier(body.expression)) return;
    const legacy = defineNames.get(body.expression.text);
    const arg = body.arguments[0];
    if (
      legacy === undefined ||
      body.arguments.length !== 1 ||
      !arg ||
      !ts.isObjectLiteralExpression(arg)
    )
      return;
    let prefix: string | null = null;
    let sourceOk = false;
    for (const prop of arg.properties) {
      const name =
        prop.name && (ts.isIdentifier(prop.name) || ts.isStringLiteralLike(prop.name))
          ? prop.name.text
          : '';
      if (name === 'key') {
        if (ts.isShorthandPropertyAssignment(prop)) {
          if (prop.name.text === keyParam) prefix = '';
          continue;
        }
        if (!ts.isPropertyAssignment(prop)) return;
        const init = prop.initializer;
        const span = ts.isTemplateExpression(init) ? init.templateSpans[0] : undefined;
        if (ts.isIdentifier(init) && init.text === keyParam) prefix = '';
        else if (
          ts.isTemplateExpression(init) &&
          init.templateSpans.length === 1 &&
          span?.literal.text === '' &&
          ts.isIdentifier(span.expression) &&
          span.expression.text === keyParam
        ) {
          prefix = init.head.text;
        }
      } else if (name === 'source') {
        sourceOk = ts.isShorthandPropertyAssignment(prop)
          ? prop.name.text === sourceParam
          : ts.isPropertyAssignment(prop) &&
            ts.isIdentifier(prop.initializer) &&
            prop.initializer.text === sourceParam;
      } else {
        return; // any other property: not a plain wrapper, so the helper's body is read as a definition
      }
    }
    if (prefix === null || !sourceOk) return;
    wrappers.set(decl.name.text, { prefix, legacy });
    wrapperBodies.add(body);
  };

  const findWrappers = (node: ts.Node) => {
    if (ts.isVariableDeclaration(node)) findWrapper(node);
    ts.forEachChild(node, findWrappers);
  };
  if (defineNames.size > 0) findWrappers(sf);

  const markIndexed = (expr: ts.Expression) => {
    let e: ts.Expression = expr;
    while (ts.isParenthesizedExpression(e) || ts.isAsExpression(e) || ts.isNonNullExpression(e)) {
      e = e.expression;
    }
    if (ts.isIdentifier(e)) result.indexed.add(e.text);
    else if (ts.isPropertyAccessExpression(e)) result.indexed.add(e.name.text);
  };

  const visit = (node: ts.Node) => {
    if (ts.isIdentifier(node)) {
      result.identifiers.set(node.text, (result.identifiers.get(node.text) ?? 0) + 1);
    }
    if (ts.isElementAccessExpression(node)) markIndexed(node.expression);
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      ts.isIdentifier(node.expression.expression) &&
      node.expression.expression.text === 'Object' &&
      ['values', 'entries', 'keys'].includes(node.expression.name.text) &&
      node.arguments[0]
    ) {
      markIndexed(node.arguments[0]);
    }
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && !wrapperBodies.has(node)) {
      const callee = node.expression.text;
      const wrapper = wrappers.get(callee);
      const legacy = defineNames.get(callee);
      if (legacy !== undefined) readDefinition(node, legacy);
      else if (wrapper) readWrapperCall(node, wrapper);
      else if (referenceNames.has(callee)) readReference(node);
    }
    ts.forEachChild(node, visit);
  };

  const readWrapperCall = (call: ts.CallExpression, wrapper: Wrapper) => {
    const [key, source] = call.arguments;
    if (
      call.arguments.length !== 2 ||
      !key ||
      !source ||
      !ts.isStringLiteralLike(key) ||
      !ts.isStringLiteralLike(source)
    ) {
      issue(call, 'a message helper takes a key and a source that are string literals');
      return;
    }
    push(call, `${wrapper.prefix}${key.text}`, source.text, {}, wrapper.legacy);
  };

  const readReference = (call: ts.CallExpression) => {
    const arg = call.arguments[0];
    if (arg && ts.isStringLiteralLike(arg) && call.arguments.length === 1) {
      result.references.push({ key: arg.text, file, line: lineOf(call) });
    } else {
      issue(call, 'messageKey() takes one string literal; keys are never computed (BR-F26-01)');
    }
  };

  const readDefinition = (call: ts.CallExpression, legacy: boolean) => {
    const arg = call.arguments[0];
    if (!arg || call.arguments.length !== 1 || !ts.isObjectLiteralExpression(arg)) {
      issue(call, 'defineMessage() takes one object literal');
      return;
    }
    let value: Record<string, unknown>;
    try {
      value = literal(arg) as Record<string, unknown>;
    } catch (error) {
      if (error instanceof NotStatic) {
        issue(call, `defineMessage() must be static: ${error.message}`);
        return;
      }
      throw error;
    }
    const str = (name: string): string | undefined =>
      typeof value[name] === 'string' ? value[name] : undefined;
    const key = str('key');
    const source = str('source');
    if (
      key === undefined ||
      source === undefined ||
      (str('description') === undefined && !legacy)
    ) {
      issue(
        call,
        legacy
          ? 'defineMessage() needs string literals for key and source'
          : 'defineMessage() needs string literals for key, source and description',
      );
      return;
    }
    push(call, key, source, value, legacy);
    if (!legacy && str('ui_element') === undefined) {
      issue(call, `"${key}": ui_element is required (BR-F26-07)`);
    }
  };

  const push = (
    call: ts.CallExpression,
    key: string,
    source: string,
    value: Record<string, unknown>,
    legacy: boolean,
  ) => {
    const str = (name: string): string | undefined =>
      typeof value[name] === 'string' ? value[name] : undefined;
    const placeholders = Array.isArray(value['placeholders'])
      ? (value['placeholders'] as PlaceholderSpec[])
      : [];
    const override = value['override'];
    const parent = call.parent;
    const containers: string[] = [];
    for (let up: ts.Node = parent; !ts.isSourceFile(up); up = up.parent) {
      if (
        (ts.isPropertyAssignment(up) || ts.isVariableDeclaration(up)) &&
        ts.isIdentifier(up.name)
      ) {
        containers.push(up.name.text);
      }
    }
    result.messages.push({
      key,
      namespace: namespaceOf(key),
      source_text: source,
      source_hash: sourceHash(source, placeholders),
      description: str('description') ?? '',
      placeholders,
      allowed_tags: Array.isArray(value['allowed_tags']) ? (value['allowed_tags'] as string[]) : [],
      max_length: typeof value['max_length'] === 'number' ? value['max_length'] : null,
      ui_element: str('ui_element') ?? 'other',
      is_overridable: override === 'org' || override === 'environment',
      override_scope: override === 'org' || override === 'environment' ? override : 'none',
      file,
      line: lineOf(call),
      identifier:
        (ts.isVariableDeclaration(parent) || ts.isPropertyAssignment(parent)) &&
        ts.isIdentifier(parent.name)
          ? parent.name.text
          : null,
      legacy,
      containers,
    });
  };

  visit(sf);
  return result;
}

const SKIP_DIRS = new Set([
  'node_modules',
  'dist',
  'coverage',
  '.turbo',
  'test',
  'tests',
  'fixtures',
  '__tests__',
]);
const SOURCE_FILE = /\.(?:ts|tsx|mts)$/;

/** Source files of every `apps/*` and `packages/*` workspace under `root`, tests excluded. */
export function findSourceFiles(root: string): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const full = join(dir, name);
      const stat = statSync(full);
      if (stat.isDirectory()) {
        if (!SKIP_DIRS.has(name)) walk(full);
      } else if (
        SOURCE_FILE.test(name) &&
        !name.endsWith('.d.ts') &&
        !/\.(?:test|spec)\./.test(name)
      ) {
        out.push(full);
      }
    }
  };
  for (const group of ['apps', 'packages']) {
    const groupDir = join(root, group);
    let workspaces: string[];
    try {
      workspaces = readdirSync(groupDir);
    } catch {
      continue;
    }
    for (const ws of workspaces) {
      const src = join(groupDir, ws, 'src');
      try {
        if (statSync(src).isDirectory()) walk(src);
      } catch {
        // workspace without src
      }
    }
  }
  return out.sort();
}

export interface Extraction {
  messages: ExtractedMessage[];
  references: KeyReference[];
  issues: ExtractionIssue[];
  /** Identifier occurrence counts across all files. */
  identifiers: Map<string, number>;
  indexed: Set<string>;
}

export function extractFromRepo(root: string): Extraction {
  const total: Extraction = {
    messages: [],
    references: [],
    issues: [],
    identifiers: new Map(),
    indexed: new Set(),
  };
  for (const path of findSourceFiles(root)) {
    // Repo-relative with `/`, so diagnostics and the payload look the same on every machine.
    const file = relative(root, path).split(sep).join('/');
    const one = extractFromSource(file, readFileSync(path, 'utf8'));
    total.messages.push(...one.messages);
    total.references.push(...one.references);
    total.issues.push(...one.issues);
    for (const name of one.indexed) total.indexed.add(name);
    for (const [name, count] of one.identifiers) {
      total.identifiers.set(name, (total.identifiers.get(name) ?? 0) + count);
    }
  }
  return total;
}
