import { MESSAGE_KEY_PATTERN } from './key.js';
import { bannedWordsIn, isRegisteredNamespace, LEGACY_NAMESPACES } from './namespaces.js';
import type { Extraction } from './extract.js';
import { analyzeIcu, IcuSyntaxError } from './icu.js';
import { validateSource, type Issue } from './validate.js';
import type { PlaceholderSpec } from './types.js';

/** What is still checked for stand-in declarations; see `ExtractedMessage.legacy`. */
const LEGACY_CODES: ReadonlySet<string> = new Set([
  'KEY_INVALID',
  'SOURCE_TOO_LONG',
  'ICU_SYNTAX_ERROR',
]);

function inferPlaceholders(source: string): PlaceholderSpec[] {
  try {
    return analyzeIcu(source).args.map((a) => ({
      name: a.name,
      type:
        a.kind === 'plural' || a.kind === 'selectordinal'
          ? 'plural'
          : a.kind === 'select'
            ? 'select'
            : a.kind === 'argument'
              ? 'string'
              : a.kind === 'number'
                ? 'number'
                : a.kind === 'date'
                  ? 'date'
                  : 'time',
      example: 1,
    }));
  } catch (error) {
    if (error instanceof IcuSyntaxError) return [];
    throw error;
  }
}

export interface Diagnostic {
  severity: 'error' | 'warning';
  file: string;
  line: number;
  code: string;
  message: string;
}

export interface RequiredKeys {
  /** Which rule requires them, for the message. */
  readonly rule: string;
  readonly keys: readonly string[];
}

export interface CheckOptions {
  /** Keys that must be declared (§8.8 item 5). Reported as warnings unless `strictRequired`. */
  readonly required?: readonly RequiredKeys[];
  readonly strictRequired?: boolean;
}

/**
 * The repository checks of F26 §8.8 items 3 to 5 over an extraction:
 * key uniqueness and namespaces, source validation, referenced keys exist, declared keys are used,
 * required labels exist.
 */
export function checkExtraction(extraction: Extraction, options: CheckOptions = {}): Diagnostic[] {
  const out: Diagnostic[] = [];
  const add = (
    severity: Diagnostic['severity'],
    file: string,
    line: number,
    code: string,
    message: string,
  ) => out.push({ severity, file, line, code, message });

  for (const i of extraction.issues) add('error', i.file, i.line, 'MESSAGE_NOT_STATIC', i.message);

  const legacyNamespaces = new Map<string, number>();
  let legacyShortKeys = 0;
  const byKey = new Map<string, (typeof extraction.messages)[number]>();
  for (const m of extraction.messages) {
    const first = byKey.get(m.key);
    if (first) {
      add(
        'error',
        m.file,
        m.line,
        'KEY_DUPLICATE',
        `"${m.key}" is already declared at ${first.file}:${String(first.line)}`,
      );
      continue;
    }
    byKey.set(m.key, m);

    const banned = bannedWordsIn(m.key, m.source_text);
    if (banned.length > 0) {
      add(
        'error',
        m.file,
        m.line,
        'BANNED_WORD',
        `${m.key}: "${banned.join('", "')}" is not a word for merchants (F26 §8.8 rule 8)`,
      );
    }

    if (m.legacy && LEGACY_NAMESPACES.has(m.namespace)) {
      legacyNamespaces.set(m.namespace, (legacyNamespaces.get(m.namespace) ?? 0) + 1);
    } else if (!isRegisteredNamespace(m.namespace)) {
      add(
        'error',
        m.file,
        m.line,
        'NAMESPACE_UNKNOWN',
        `namespace "${m.namespace}" of "${m.key}" is not registered`,
      );
    }
    if (m.legacy) {
      // The dashboard stand-in has no description, ui_element or placeholder list: what it can
      // get wrong today is the key, the namespace and the ICU syntax of the source.
      if (!MESSAGE_KEY_PATTERN.test(m.key)) {
        add(
          'error',
          m.file,
          m.line,
          'KEY_INVALID',
          `${m.key}: key must be lower snake case <namespace>.<name>`,
        );
      } else if (m.key.split('.').length < 3) {
        legacyShortKeys += 1;
      }
      for (const issue of validateSource({
        key: m.key,
        source: m.source_text,
        description: 'stand-in declaration without translator context',
        ui_element: 'other',
        placeholders: inferPlaceholders(m.source_text),
      }).errors) {
        if (LEGACY_CODES.has(issue.code) && issue.code !== 'KEY_INVALID') {
          add('error', m.file, m.line, issue.code, `${m.key}: ${issue.message}`);
        }
      }
      continue;
    }
    const result = validateSource({
      key: m.key,
      source: m.source_text,
      description: m.description,
      ui_element: m.ui_element as never,
      placeholders: m.placeholders,
      allowed_tags: m.allowed_tags as never,
      ...(m.max_length === null ? {} : { max_length: m.max_length }),
      ...(m.override_scope === 'none' ? {} : { override: m.override_scope }),
    });
    for (const issue of result.errors)
      add('error', m.file, m.line, issue.code, `${m.key}: ${issue.message}`);
    for (const issue of result.warnings)
      add('warning', m.file, m.line, issue.code, `${m.key}: ${issue.message}`);
  }

  for (const ref of extraction.references) {
    if (!byKey.has(ref.key)) {
      add(
        'error',
        ref.file,
        ref.line,
        'KEY_UNKNOWN',
        `"${ref.key}" is not declared with defineMessage()`,
      );
    }
  }

  const legacyCount = [...byKey.values()].filter((m) => m.legacy).length;
  if (legacyCount > 0) {
    add(
      'warning',
      'apps/admin/src/shared/i18n',
      0,
      'MESSAGE_CONTEXT_MISSING',
      `${String(legacyCount)} dashboard messages are declared through the stand-in defineMessage and have no description or ui_element yet (BR-F26-07); they get them when each module moves to @commerce/messages`,
    );
  }

  if (legacyNamespaces.size > 0 || legacyShortKeys > 0) {
    const list = [...legacyNamespaces].map(([name, n]) => `${name} (${String(n)})`).join(', ');
    add(
      'warning',
      'apps/admin/src/shared/i18n',
      0,
      'KEY_LEGACY_SHAPE',
      `${String(legacyShortKeys)} dashboard keys have fewer than three segments and ${String([...legacyNamespaces.values()].reduce((a, b) => a + b, 0))} use namespaces that are not registered in F26 §5.2: ${list}`,
    );
  }

  const referenced = new Set(extraction.references.map((r) => r.key));
  for (const m of byKey.values()) {
    if (referenced.has(m.key)) continue;
    // A descriptor assigned to a variable is used when the name appears anywhere besides its
    // declaration; one that is not assigned (passed or exported inline) is taken as used.
    if (m.containers.some((name) => extraction.indexed.has(name))) continue;
    if (m.identifier !== null && (extraction.identifiers.get(m.identifier) ?? 0) <= 1) {
      add('warning', m.file, m.line, 'KEY_UNUSED', `"${m.key}" is declared but never used`);
    }
  }

  for (const requirement of options.required ?? []) {
    const missing = requirement.keys.filter((key) => !byKey.has(key));
    if (missing.length === 0) continue;
    const shown = missing.slice(0, 3).join(', ');
    add(
      options.strictRequired === true ? 'error' : 'warning',
      'packages/messages',
      0,
      'KEY_REQUIRED_MISSING',
      `${requirement.rule}: ${String(missing.length)} required keys are not declared (${shown}${missing.length > 3 ? ', …' : ''})`,
    );
  }
  return out;
}

export function issuesToDiagnostics(
  file: string,
  line: number,
  issues: readonly Issue[],
): Diagnostic[] {
  return issues.map((i) => ({ severity: 'error', file, line, code: i.code, message: i.message }));
}
