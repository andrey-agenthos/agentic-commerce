// F26 §8.2/§8.4: renders ICU messages. Shared by the server (API errors, emails, `ui_i18n.render`)
// and the dashboard runtime. Catalog texts already contain fallbacks (§8.5), so resolution is one
// lookup; overrides, when present, are merged into the lookup by the caller.
import { IntlMessageFormat, type PrimitiveType } from 'intl-messageformat';
import { formatList, formatMoney, formatDate, type FormatOptions } from './format.js';
import {
  MAX_MESSAGE_REF_DEPTH,
  enumLabelKey,
  isDeferredParam,
  type DeferredMessage,
  type DeferredParam,
  type MessageParams,
} from './params.js';
import type { MessageDescriptor } from '../types.js';

export type MessageLookup = (key: string) => string | undefined;

export interface TranslatorOptions {
  /** UI language: picks the plural rules of the text. */
  readonly locale: string;
  /** Formatting locale (BR-F26-12): numbers, dates and lists. Defaults to the UI language. */
  readonly formattingLocale?: string;
  readonly timeZone?: string;
  /** Compiled texts of the UI language, fallbacks merged in. */
  readonly lookup: MessageLookup;
  /**
   * Applied to the English source of a message the catalog lacks (the compiled-in last resort).
   * The dashboard sets it for pseudo-locales, so an uncatalogued string is still visibly pseudo.
   */
  readonly transformSource?: (source: string) => string;
  /** Called once per missing key (the sampled `i18n.missing_key` event, BR-F26-21). */
  readonly onMissing?: (key: string) => void;
}

/** What a rich tag renders to; `children` are the already formatted parts between the tags. */
export type TagRenderer<T> = (children: readonly (string | T)[]) => T | string;
export type TagRenderers<T> = Readonly<Record<string, TagRenderer<T>>>;

/** A message could not be rendered: unknown key, a placeholder without a value, or bad ICU. */
export class RenderError extends Error {
  constructor(
    readonly code: 'MESSAGE_KEY_UNKNOWN' | 'PLACEHOLDER_MISMATCH' | 'ICU_SYNTAX_ERROR',
    message: string,
    readonly key: string,
  ) {
    super(message);
    this.name = 'RenderError';
  }
}

const COMPILED_LIMIT = 2000;
const PLAIN_TAGS = ['b', 'i', 'code', 'link', 'kbd'] as const;

type Compiled = IntlMessageFormat;

/**
 * Compiles and formats messages for one UI language and formatting locale. Compiled messages are
 * cached by text (LRU-ish: the cache is cleared when it grows past a limit, texts recompile in
 * microseconds).
 */
export class Translator {
  readonly locale: string;
  readonly formatting: FormatOptions;
  readonly #lookup: MessageLookup;
  readonly #onMissing: ((key: string) => void) | undefined;
  readonly #transformSource: ((source: string) => string) | undefined;
  readonly #compiled = new Map<string, Compiled>();
  readonly #reported = new Set<string>();

  constructor(options: TranslatorOptions) {
    this.locale = options.locale;
    this.formatting = {
      locale: options.formattingLocale ?? options.locale,
      ...(options.timeZone === undefined ? {} : { timeZone: options.timeZone }),
    };
    this.#lookup = options.lookup;
    this.#onMissing = options.onMissing;
    this.#transformSource = options.transformSource;
  }

  /** Whether the catalog has the key. */
  has(key: string): boolean {
    return this.#lookup(key) !== undefined;
  }

  /**
   * Renders a declared message. The English source compiled into the code is the last resort, so
   * a raw key is never shown (BR-F26-21).
   */
  t(message: MessageDescriptor, params: MessageParams = {}): string {
    const text = this.#text(message.key, message.source);
    return this.#format(message.key, text, params, 0);
  }

  /** Like {@link t}, with tags rendered by `tags` (`<b>…</b>`, `<link>…</link>`). */
  rich<T>(
    message: MessageDescriptor,
    params: MessageParams,
    tags: TagRenderers<T>,
  ): (string | T)[] {
    const text = this.#text(message.key, message.source);
    return this.#formatRich(message.key, text, params, tags, 0);
  }

  /**
   * Renders a stored `{message_key, params}` (BR-F26-22). Returns `fallback` when the catalog has
   * no such key; throws {@link RenderError} when there is none either.
   */
  deferred(message: DeferredMessage, fallback?: string): string {
    return this.key(message.message_key, message.params ?? {}, fallback, 0);
  }

  /** Renders a message by key; used by the server for error envelopes and nested references. */
  key(key: string, params: MessageParams = {}, fallback?: string, depth = 0): string {
    const text = this.#lookup(key) ?? fallback;
    if (text === undefined) {
      this.#missing(key);
      throw new RenderError('MESSAGE_KEY_UNKNOWN', `Unknown message key "${key}".`, key);
    }
    if (this.#lookup(key) === undefined) this.#missing(key);
    return this.#format(key, text, params, depth);
  }

  #text(key: string, source: string): string {
    const found = this.#lookup(key);
    if (found !== undefined) return found;
    this.#missing(key);
    return this.#transformSource?.(source) ?? source;
  }

  #missing(key: string): void {
    if (this.#reported.has(key)) return;
    this.#reported.add(key);
    this.#onMissing?.(key);
  }

  #compile(key: string, text: string): Compiled {
    let compiled = this.#compiled.get(text);
    if (compiled === undefined) {
      try {
        compiled = new IntlMessageFormat(text, this.locale, undefined, {
          formatters: {
            getNumberFormat: (_locales, options) =>
              new Intl.NumberFormat(this.formatting.locale, options as Intl.NumberFormatOptions),
            getDateTimeFormat: (_locales, options) =>
              new Intl.DateTimeFormat(this.formatting.locale, {
                timeZone: this.formatting.timeZone ?? 'UTC',
                ...(options as Intl.DateTimeFormatOptions),
              }),
            getPluralRules: (locales, options) => new Intl.PluralRules(locales, options),
          },
        });
      } catch (error) {
        throw new RenderError('ICU_SYNTAX_ERROR', (error as Error).message, key);
      }
      if (this.#compiled.size >= COMPILED_LIMIT) this.#compiled.clear();
      this.#compiled.set(text, compiled);
    }
    return compiled;
  }

  #values(params: MessageParams, depth: number): Record<string, PrimitiveType> {
    const values: Record<string, PrimitiveType> = {};
    for (const [name, value] of Object.entries(params)) {
      values[name] = isDeferredParam(value) ? this.#coerce(value, depth) : value;
    }
    return values;
  }

  /** BR-F26-23: typed params become what ICU needs (§8.4 `coerce`). */
  #coerce(param: DeferredParam, depth: number): PrimitiveType {
    switch (param.kind) {
      case 'string':
      case 'number':
        return param.value;
      case 'money':
        return formatMoney(param.amount, param.currency, this.formatting);
      case 'date':
        return formatDate(param.value, this.formatting, 'date');
      case 'datetime':
        return formatDate(param.value, this.formatting, 'datetime');
      case 'entity_ref':
        return param.label;
      case 'enum_ref': {
        const label = this.#lookup(enumLabelKey(param.enum, param.value));
        return label === undefined ? param.value : this.#format(param.value, label, {}, depth);
      }
      case 'message_ref':
        if (depth >= MAX_MESSAGE_REF_DEPTH) return '';
        return this.key(param.key, param.params ?? {}, undefined, depth + 1);
      case 'list':
        return formatList(
          param.items.map((item) => String(this.#coerce(item, depth))),
          this.formatting,
        );
    }
  }

  #format(key: string, text: string, params: MessageParams, depth: number): string {
    const compiled = this.#compile(key, text);
    const tags = Object.fromEntries(
      PLAIN_TAGS.map((tag) => [tag, (chunks: unknown) => joinPlain(chunks)]),
    );
    try {
      const out = compiled.format<string>({
        ...tags,
        br: () => '\n',
        // Last: a placeholder named like a tag (`{code}`) is a value, not the tag renderer.
        ...this.#values(params, depth),
      });
      return Array.isArray(out) ? out.join('') : out;
    } catch (error) {
      throw this.#asRenderError(key, error);
    }
  }

  #formatRich<T>(
    key: string,
    text: string,
    params: MessageParams,
    tags: TagRenderers<T>,
    depth: number,
  ): (string | T)[] {
    const compiled = this.#compile(key, text);
    const handlers: Record<string, (chunks: unknown) => unknown> = {
      br: () => '\n',
    };
    for (const tag of PLAIN_TAGS) {
      const render = tags[tag];
      handlers[tag] = (chunks) => (render ? render(toParts<T>(chunks)) : joinPlain(chunks));
    }
    try {
      const out = compiled.format<T | string>({
        ...handlers,
        ...this.#values(params, depth),
      } as Record<string, PrimitiveType>);
      return Array.isArray(out) ? out : [out];
    } catch (error) {
      throw this.#asRenderError(key, error);
    }
  }

  #asRenderError(key: string, error: unknown): RenderError {
    if (error instanceof RenderError) return error;
    const message = error instanceof Error ? error.message : String(error);
    return new RenderError('PLACEHOLDER_MISMATCH', message, key);
  }
}

function toParts<T>(chunks: unknown): (string | T)[] {
  return (Array.isArray(chunks) ? chunks : [chunks]) as (string | T)[];
}

function joinPlain(chunks: unknown): string {
  return toParts<unknown>(chunks)
    .map((part) => (typeof part === 'string' ? part : String(part)))
    .join('');
}
