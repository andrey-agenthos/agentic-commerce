import { isRegisteredNamespace } from './namespaces.js';
import type { Extraction } from './extract.js';
import { validateSource, type Issue } from './validate.js';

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

    if (!isRegisteredNamespace(m.namespace)) {
      add(
        'error',
        m.file,
        m.line,
        'NAMESPACE_UNKNOWN',
        `namespace "${m.namespace}" of "${m.key}" is not registered`,
      );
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

  const referenced = new Set(extraction.references.map((r) => r.key));
  for (const m of byKey.values()) {
    if (referenced.has(m.key)) continue;
    // A descriptor assigned to a variable is used when the name appears anywhere besides its
    // declaration; one that is not assigned (passed or exported inline) is taken as used.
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
