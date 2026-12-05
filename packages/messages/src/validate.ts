import { analyzeIcu, IcuSyntaxError, type ArgKind, type IcuAnalysis } from './icu.js';
import { renderForLength, textLength, type ExampleValues } from './render.js';
import {
  ALLOWED_TAGS,
  PLACEHOLDER_TYPES,
  UI_ELEMENTS,
  type MessageDefinition,
  type PlaceholderSpec,
  type PlaceholderType,
} from './types.js';
import { keyFormatProblem } from './key.js';

export type IssueCode =
  // F26 §8.3: translations and overrides
  | 'ICU_SYNTAX_ERROR'
  | 'PLACEHOLDER_MISMATCH'
  | 'PLURAL_CATEGORY_MISSING'
  | 'TAG_NOT_ALLOWED'
  | 'TEXT_TOO_LONG'
  | 'GLOSSARY_TERM_DIFFERS'
  | 'GLOSSARY_DO_NOT_TRANSLATE'
  // F26 §8.8 item 4 and BR-F26-07/08: source messages
  | 'KEY_INVALID'
  | 'SOURCE_TOO_LONG'
  | 'DESCRIPTION_TOO_SHORT'
  | 'DESCRIPTION_TOO_LONG'
  | 'UI_ELEMENT_INVALID'
  | 'MAX_LENGTH_REQUIRED'
  | 'MAX_LENGTH_INVALID'
  | 'PLACEHOLDER_NAME_INVALID'
  | 'PLACEHOLDER_TYPE_INVALID'
  | 'PLACEHOLDER_DUPLICATE'
  | 'PLACEHOLDER_UNDECLARED'
  | 'PLACEHOLDER_UNUSED'
  | 'PLACEHOLDER_EXAMPLE_MISSING'
  | 'PLACEHOLDER_TYPE_MISMATCH'
  | 'ALLOWED_TAG_INVALID'
  | 'OVERRIDE_SCOPE_INVALID';

export interface Issue {
  readonly code: IssueCode;
  readonly message: string;
  /** Zero-based offset into the text for syntax errors. */
  readonly position?: number;
  readonly detail?: Readonly<Record<string, unknown>>;
}

export interface ValidationResult {
  readonly ok: boolean;
  readonly errors: readonly Issue[];
  readonly warnings: readonly Issue[];
}

/** The part of `ui_message` that validating a text needs. */
export interface MessageContext {
  readonly source_text: string;
  readonly placeholders: readonly PlaceholderSpec[];
  readonly allowed_tags: readonly string[];
  readonly max_length?: number | undefined;
}

export interface GlossaryEntry {
  readonly term: string;
  readonly translation?: string | undefined;
  readonly do_not_translate: boolean;
}

export interface ValidateTextOptions {
  /** Translation: `max_length`; override: `max_length * 1.5` (BR-F26-62). */
  readonly lengthFactor?: number;
  readonly glossary?: readonly GlossaryEntry[];
}

export const MAX_SOURCE_LENGTH = 4000;
export const MAX_EMAIL_SUBJECT_LENGTH = 78;
const PLACEHOLDER_NAME = /^[a-z][a-z0-9_]*$/;
/** UI elements whose text must carry a `max_length` (BR-F26-07). */
const LENGTH_REQUIRED: readonly string[] = ['button', 'label', 'email_subject'];

type Category = 'text' | 'numeric' | 'temporal' | 'select';
const categoryOf = (kind: ArgKind): Category => {
  switch (kind) {
    case 'argument':
      return 'text';
    case 'number':
    case 'plural':
    case 'selectordinal':
      return 'numeric';
    case 'date':
    case 'time':
      return 'temporal';
    case 'select':
      return 'select';
  }
};
/** A plain `{name}` is compatible with everything but `select`, which needs its branches. */
const compatible = (a: ArgKind, b: ArgKind): boolean => {
  const ca = categoryOf(a);
  const cb = categoryOf(b);
  return ca === cb || (ca === 'text' && cb !== 'select') || (cb === 'text' && ca !== 'select');
};

function exampleValues(placeholders: readonly PlaceholderSpec[]): ExampleValues {
  return Object.fromEntries(placeholders.map((p) => [p.name, p.example]));
}

/**
 * F26 §8.3 for a translation or an override of `message` in `locale`. Errors reject the text;
 * warnings are shown to the author.
 *
 * Deviation from the pseudo-code of §8.3, which only warns: a plural that lacks a category the
 * locale needs is an **error** (`PLURAL_CATEGORY_MISSING`), as AC-F26-05 and §5.4 require.
 */
export function validateText(
  message: MessageContext,
  text: string,
  locale: string,
  options: ValidateTextOptions = {},
): ValidationResult {
  const errors: Issue[] = [];
  const warnings: Issue[] = [];

  let ast: IcuAnalysis;
  try {
    ast = analyzeIcu(text);
  } catch (error) {
    if (error instanceof IcuSyntaxError) {
      errors.push({ code: 'ICU_SYNTAX_ERROR', message: error.message, position: error.position });
      return { ok: false, errors, warnings };
    }
    throw error;
  }

  let source: IcuAnalysis | undefined;
  try {
    source = analyzeIcu(message.source_text);
  } catch {
    // An invalid source is reported by validateSource; translations cannot be compared to it.
  }

  if (source) {
    const sourceArgs = new Map(source.args.map((a) => [a.name, a.kind]));
    const textArgs = new Map(ast.args.map((a) => [a.name, a.kind]));
    const missing = [...sourceArgs.keys()].filter((n) => !textArgs.has(n));
    const extra = [...textArgs.keys()].filter((n) => !sourceArgs.has(n));
    const typeDiffers = [...sourceArgs].filter(([n, k]) => {
      const other = textArgs.get(n);
      return other !== undefined && !compatible(k, other);
    });
    if (missing.length > 0 || extra.length > 0 || typeDiffers.length > 0) {
      errors.push({
        code: 'PLACEHOLDER_MISMATCH',
        message: `placeholders differ from the source: missing [${missing.join(', ')}], extra [${extra.join(', ')}], different type [${typeDiffers.map(([n]) => n).join(', ')}]`,
        detail: { missing, extra, type_differs: typeDiffers.map(([n]) => n) },
      });
    }
  }

  const cardinal = pluralCategories(locale, 'cardinal');
  const ordinal = pluralCategories(locale, 'ordinal');
  for (const plural of ast.plurals) {
    const required = plural.ordinal ? ordinal : cardinal;
    const lacking = ['other', ...required.filter((c) => c !== 'other')].filter(
      (c) => !(c === 'other' ? plural.hasOther : plural.categories.includes(c)),
    );
    for (const category of lacking) {
      errors.push({
        code: 'PLURAL_CATEGORY_MISSING',
        message: `{${plural.name}, ${plural.ordinal ? 'selectordinal' : 'plural'}} has no "${category}" branch, which ${locale} needs`,
        detail: { argument: plural.name, category },
      });
    }
  }

  for (const tag of ast.tags) {
    if (!message.allowed_tags.includes(tag)) {
      errors.push({
        code: 'TAG_NOT_ALLOWED',
        message: `tag <${tag}> is not allowed for this message`,
        detail: { tag },
      });
    }
  }

  if (message.max_length !== undefined && errors.length === 0) {
    const limit = Math.floor(message.max_length * (options.lengthFactor ?? 1));
    const rendered = renderForLength(ast.ast, exampleValues(message.placeholders), locale);
    if (textLength(rendered) > limit) {
      errors.push({
        code: 'TEXT_TOO_LONG',
        message: `renders ${String(textLength(rendered))} characters with the example values, the limit is ${String(limit)}`,
        detail: { rendered_length: textLength(rendered), limit },
      });
    }
  }

  if (options.glossary)
    warnings.push(...glossaryWarnings(message.source_text, text, options.glossary));

  return { ok: errors.length === 0, errors, warnings };
}

function pluralCategories(locale: string, type: 'cardinal' | 'ordinal'): string[] {
  return new Intl.PluralRules(locale, { type }).resolvedOptions().pluralCategories;
}

function glossaryWarnings(
  source: string,
  text: string,
  glossary: readonly GlossaryEntry[],
): Issue[] {
  const issues: Issue[] = [];
  const has = (haystack: string, needle: string) =>
    haystack.toLocaleLowerCase().includes(needle.toLocaleLowerCase());
  for (const entry of glossary) {
    if (!has(source, entry.term)) continue;
    if (entry.do_not_translate) {
      if (!has(text, entry.term)) {
        issues.push({
          code: 'GLOSSARY_DO_NOT_TRANSLATE',
          message: `"${entry.term}" must stay untranslated`,
          detail: { term: entry.term },
        });
      }
    } else if (entry.translation !== undefined && !has(text, entry.translation)) {
      issues.push({
        code: 'GLOSSARY_TERM_DIFFERS',
        message: `"${entry.term}" is "${entry.translation}" in the glossary`,
        detail: { term: entry.term, translation: entry.translation },
      });
    }
  }
  return issues;
}

/**
 * Validates a source message as declared in code (F26 §8.8 item 4, BR-F26-01/07/08): key format,
 * valid ICU in the source locale, placeholders declared, typed, exemplified and used, translator
 * context present, `max_length` where required.
 */
export function validateSource(definition: MessageDefinition): ValidationResult {
  const errors: Issue[] = [];
  const warnings: Issue[] = [];
  const placeholders = definition.placeholders ?? [];
  const allowedTags = definition.allowed_tags ?? [];
  const add = (code: IssueCode, message: string, detail?: Record<string, unknown>) =>
    errors.push(detail ? { code, message, detail } : { code, message });

  const keyProblem = keyFormatProblem(definition.key);
  if (keyProblem) add('KEY_INVALID', `key "${definition.key}": ${keyProblem}`);

  if (textLength(definition.source) > MAX_SOURCE_LENGTH) {
    add('SOURCE_TOO_LONG', `source is longer than ${String(MAX_SOURCE_LENGTH)} characters`);
  }
  const description = definition.description.trim();
  if (description.length < 10) {
    add('DESCRIPTION_TOO_SHORT', 'description needs at least 10 characters of translator context');
  } else if (description.length > 1000) {
    add('DESCRIPTION_TOO_LONG', 'description is longer than 1 000 characters');
  }
  if (!(UI_ELEMENTS as readonly string[]).includes(definition.ui_element)) {
    add(
      'UI_ELEMENT_INVALID',
      `ui_element "${definition.ui_element}" is not one of ${UI_ELEMENTS.join(', ')}`,
    );
  }
  if (definition.max_length !== undefined) {
    if (
      !Number.isInteger(definition.max_length) ||
      definition.max_length < 1 ||
      definition.max_length > 4000
    ) {
      add('MAX_LENGTH_INVALID', 'max_length must be an integer from 1 to 4000');
    } else if (
      definition.ui_element === 'email_subject' &&
      definition.max_length > MAX_EMAIL_SUBJECT_LENGTH
    ) {
      add(
        'MAX_LENGTH_INVALID',
        `an email subject is at most ${String(MAX_EMAIL_SUBJECT_LENGTH)} characters`,
      );
    }
  } else if (LENGTH_REQUIRED.includes(definition.ui_element)) {
    add('MAX_LENGTH_REQUIRED', `a ${definition.ui_element} message needs max_length (BR-F26-07)`);
  }
  for (const tag of allowedTags) {
    if (!(ALLOWED_TAGS as readonly string[]).includes(tag)) {
      add('ALLOWED_TAG_INVALID', `allowed tag "${tag}" is not one of ${ALLOWED_TAGS.join(', ')}`);
    }
  }
  if (definition.override === 'environment' && !definition.key.startsWith('storefront.')) {
    add('OVERRIDE_SCOPE_INVALID', 'environment overrides exist only in namespace "storefront"');
  }

  const seen = new Set<string>();
  for (const p of placeholders) {
    if (!PLACEHOLDER_NAME.test(p.name)) {
      add(
        'PLACEHOLDER_NAME_INVALID',
        `placeholder "${p.name}" must be a named snake_case argument, never {0} (BR-F26-08)`,
      );
    }
    if (seen.has(p.name)) add('PLACEHOLDER_DUPLICATE', `placeholder "${p.name}" is declared twice`);
    seen.add(p.name);
    if (!(PLACEHOLDER_TYPES as readonly string[]).includes(p.type)) {
      add('PLACEHOLDER_TYPE_INVALID', `placeholder "${p.name}" has unknown type "${p.type}"`);
    }
    if (p.example === '') {
      add('PLACEHOLDER_EXAMPLE_MISSING', `placeholder "${p.name}" needs an example value`);
    }
  }

  let analysis: IcuAnalysis | undefined;
  try {
    analysis = analyzeIcu(definition.source);
  } catch (error) {
    if (!(error instanceof IcuSyntaxError)) throw error;
    errors.push({ code: 'ICU_SYNTAX_ERROR', message: error.message, position: error.position });
  }

  if (analysis) {
    const declared = new Map(placeholders.map((p) => [p.name, p.type]));
    for (const arg of analysis.args) {
      const type = declared.get(arg.name);
      if (type === undefined) {
        add(
          'PLACEHOLDER_UNDECLARED',
          `{${arg.name}} is used in the source but not declared in placeholders`,
        );
      } else if (!typeFits(type, arg.kind)) {
        add(
          'PLACEHOLDER_TYPE_MISMATCH',
          `{${arg.name}} is a ${arg.kind} argument but declared as ${type}`,
        );
      }
    }
    const used = new Set(analysis.args.map((a) => a.name));
    for (const p of placeholders) {
      if (!used.has(p.name) && p.type !== 'tag') {
        add('PLACEHOLDER_UNUSED', `placeholder "${p.name}" is declared but not used in the source`);
      }
    }
    for (const tag of analysis.tags) {
      if (!allowedTags.includes(tag as never)) {
        add(
          'TAG_NOT_ALLOWED',
          `tag <${tag}> is used in the source but not listed in allowed_tags`,
          { tag },
        );
      }
    }
    for (const plural of analysis.plurals) {
      const required = pluralCategories('en', plural.ordinal ? 'ordinal' : 'cardinal');
      for (const category of required) {
        if (!(category === 'other' ? plural.hasOther : plural.categories.includes(category))) {
          add(
            'PLURAL_CATEGORY_MISSING',
            `{${plural.name}} has no "${category}" branch, which English needs`,
            {
              argument: plural.name,
              category,
            },
          );
        }
      }
    }
    if (definition.max_length !== undefined && errors.length === 0) {
      const rendered = renderForLength(analysis.ast, exampleValues(placeholders), 'en');
      if (textLength(rendered) > definition.max_length) {
        add(
          'TEXT_TOO_LONG',
          `the source renders ${String(textLength(rendered))} characters, max_length is ${String(definition.max_length)}`,
        );
      }
    }
  }

  return { ok: errors.length === 0, errors, warnings };
}

/** Which declared placeholder types may be used for which ICU argument kind. */
function typeFits(type: PlaceholderType, kind: ArgKind): boolean {
  switch (kind) {
    case 'argument':
      return true;
    case 'number':
      return ['number', 'integer', 'money', 'unit', 'plural'].includes(type);
    case 'plural':
    case 'selectordinal':
      return ['number', 'integer', 'plural'].includes(type);
    case 'select':
      return ['string', 'select', 'enum_ref'].includes(type);
    case 'date':
    case 'time':
      return ['date', 'time', 'datetime', 'relative_time'].includes(type);
  }
}
