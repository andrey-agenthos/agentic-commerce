// F26 §8.4 server-side rendering: resolves a message key in a UI language from the published
// catalogs and formats it. Used for the error envelope, `ui_i18n.render` and (later) emails.
import { ERROR_MESSAGES, type ErrorBody } from '@commerce/contracts';
import {
  catalogPath,
  manifestPath,
  type CatalogPayload,
  type Manifest,
} from '@commerce/messages/catalog';
import {
  Translator,
  type DeferredMessage,
  type DeferredParam,
  type MessageParams,
} from '@commerce/messages/runtime';
import { lookupLocale, parseAcceptLanguage } from './negotiation.js';
import type { CatalogStorage } from './catalog-storage.js';

export const SOURCE_LANGUAGE = 'en';
/** Namespaces every render loads: standard error messages and the shared enum labels. */
const BASE_NAMESPACES = ['errors', 'enums_core'] as const;
const DEFAULT_TTL_MS = 60_000;

export type RenderContext = {
  /** UI language. Defaults to English. */
  language?: string;
  formattingLocale?: string;
  timeZone?: string;
};

export type ServerMessagesOptions = {
  storage: CatalogStorage;
  /** The platform version whose published catalogs are served; none means English sources only. */
  version?: string | (() => string | undefined);
  /** Codes of the locales usable for the `api_messages` surface (F26 §8.1). `en` is always usable. */
  usableLocales: () => Promise<readonly string[]>;
  /** English texts compiled into the code, the last resort of BR-F26-21. */
  sources?: Readonly<Record<string, string>>;
  ttlMs?: number;
  clock?: () => number;
  onMissing?: (key: string, language: string) => void;
};

type Cached<T> = { value: T; expires: number };

const namespaceOf = (key: string): string => key.slice(0, key.indexOf('.'));

/** Walks typed params for the namespaces their labels and nested messages live in. */
function referencedNamespaces(
  params: readonly DeferredParam[],
  into: Set<string>,
  depth = 0,
): void {
  for (const param of params) {
    if (param.kind === 'enum_ref') into.add(namespaceOf(param.enum));
    else if (param.kind === 'message_ref' && depth < 3) {
      into.add(namespaceOf(param.key));
      referencedNamespaces(Object.values(param.params ?? {}), into, depth + 1);
    } else if (param.kind === 'list') referencedNamespaces(param.items, into, depth);
  }
}

const isTyped = (value: unknown): value is DeferredParam =>
  typeof value === 'object' && value !== null && !(value instanceof Date) && 'kind' in value;

export class ServerMessages {
  readonly #options: ServerMessagesOptions;
  readonly #sources: Readonly<Record<string, string>>;
  readonly #manifests = new Map<string, Cached<Manifest | undefined>>();
  readonly #namespaces = new Map<string, Cached<Readonly<Record<string, string>>>>();
  #usable: Cached<readonly string[]> | undefined;

  constructor(options: ServerMessagesOptions) {
    this.#options = options;
    this.#sources = options.sources ?? englishErrorSources();
  }

  #now(): number {
    return (this.#options.clock ?? Date.now)();
  }

  #version(): string | undefined {
    const { version } = this.#options;
    return typeof version === 'function' ? version() : version;
  }

  /** §8.1 `resolve_preauth_language` for the API: `Accept-Language` lookup, else English. */
  async negotiate(acceptLanguage: string | undefined): Promise<string> {
    const usable = await this.usable();
    return lookupLocale(parseAcceptLanguage(acceptLanguage), usable) ?? SOURCE_LANGUAGE;
  }

  async usable(): Promise<readonly string[]> {
    const now = this.#now();
    if (this.#usable !== undefined && this.#usable.expires > now) return this.#usable.value;
    const codes = await this.#options.usableLocales();
    const value = [...new Set([SOURCE_LANGUAGE, ...codes])];
    this.#usable = { value, expires: now + (this.#options.ttlMs ?? DEFAULT_TTL_MS) };
    return value;
  }

  async #manifest(language: string): Promise<Manifest | undefined> {
    const version = this.#version();
    if (version === undefined) return undefined;
    const key = `${version}/${language}`;
    const now = this.#now();
    const hit = this.#manifests.get(key);
    if (hit !== undefined && hit.expires > now) return hit.value;
    let manifest: Manifest | undefined;
    try {
      const body = await this.#options.storage.get(manifestPath(version, language));
      manifest = body === undefined ? undefined : (JSON.parse(body) as Manifest);
    } catch {
      // A missing or unreadable catalog must not fail a request: the English source is served.
      manifest = undefined;
    }
    this.#manifests.set(key, {
      value: manifest,
      expires: now + (this.#options.ttlMs ?? DEFAULT_TTL_MS),
    });
    return manifest;
  }

  /** Where the catalogs of `language` are published, for `ui_i18n.bootstrap`; `undefined` while there are none. */
  async catalogLocation(
    language: string,
  ): Promise<
    { version: string; manifestUrl: string; fallbackChain: readonly string[] } | undefined
  > {
    const version = this.#version();
    const manifest = await this.#manifest(language);
    if (version === undefined || manifest === undefined) return undefined;
    return {
      version,
      manifestUrl: this.#options.storage.url(manifestPath(version, language)),
      fallbackChain: manifest.fallback_chain,
    };
  }

  async #namespace(language: string, namespace: string): Promise<Readonly<Record<string, string>>> {
    const version = this.#version();
    const manifest = await this.#manifest(language);
    const entry = manifest?.namespaces[namespace];
    if (version === undefined || entry === undefined) return {};
    const key = `${version}/${language}/${namespace}/${entry.hash}`;
    const hit = this.#namespaces.get(key);
    if (hit !== undefined) return hit.value;
    let messages: Readonly<Record<string, string>> = {};
    try {
      const body = await this.#options.storage.get(
        catalogPath(version, language, namespace, entry.hash),
      );
      if (body !== undefined) messages = (JSON.parse(body) as CatalogPayload).messages;
    } catch {
      messages = {};
    }
    // Hashes are immutable, so a cached payload never goes stale; the cap bounds memory.
    if (this.#namespaces.size > 500) this.#namespaces.clear();
    this.#namespaces.set(key, { value: messages, expires: Number.POSITIVE_INFINITY });
    return messages;
  }

  /** The published texts of one namespace in `language` (fallback chain applied by the build); `{}` while none is published. */
  async namespaceMessages(
    language: string,
    namespace: string,
  ): Promise<Readonly<Record<string, string>>> {
    return this.#namespace(language, namespace);
  }

  /** A translator that has the given namespaces of `language` loaded. */
  async translator(context: RenderContext, namespaces: Iterable<string> = []): Promise<Translator> {
    const language = context.language ?? SOURCE_LANGUAGE;
    const wanted = new Set<string>([...BASE_NAMESPACES, ...namespaces]);
    const loaded = await Promise.all([...wanted].map((ns) => this.#namespace(language, ns)));
    const merged = Object.assign({}, ...loaded) as Record<string, string>;
    const sources = this.#sources;
    return new Translator({
      locale: language,
      ...(context.formattingLocale === undefined
        ? {}
        : { formattingLocale: context.formattingLocale }),
      ...(context.timeZone === undefined ? {} : { timeZone: context.timeZone }),
      lookup: (key) => merged[key] ?? sources[key],
      onMissing: (key) => this.#options.onMissing?.(key, language),
    });
  }

  /** Renders a key; `undefined` when neither the catalog nor the compiled-in sources know it. */
  async render(message: DeferredMessage, context: RenderContext = {}): Promise<string | undefined> {
    const namespaces = new Set<string>([namespaceOf(message.message_key)]);
    referencedNamespaces(Object.values(message.params ?? {}), namespaces);
    const translator = await this.translator(context, namespaces);
    if (!translator.has(message.message_key)) return undefined;
    return translator.deferred(message);
  }

  /** Renders plain values for a known key (used for envelope `params`, always strings). */
  async renderPlain(
    key: string,
    params: MessageParams | undefined,
    context: RenderContext,
    fallback: string,
  ): Promise<string> {
    const translator = await this.translator(context, [namespaceOf(key)]);
    try {
      return translator.key(key, params ?? {}, fallback);
    } catch {
      // A catalog text that does not fit the params never breaks the response: show the English one.
      return fallback;
    }
  }

  /**
   * BR-F26-24: renders `message` of every item in the request language from `message_key` and
   * `params`. A key the catalogs do not know keeps its English text.
   */
  async localizeError(body: ErrorBody, acceptLanguage: string | undefined): Promise<ErrorBody> {
    const language = await this.negotiate(acceptLanguage);
    if (language === SOURCE_LANGUAGE && this.#version() === undefined) return body;
    const errors = await Promise.all(
      body.errors.map(async (item) => ({
        ...item,
        message: await this.renderPlain(item.message_key, item.params, { language }, item.message),
      })),
    );
    return { ...body, errors };
  }
}

function englishErrorSources(): Record<string, string> {
  return Object.fromEntries(
    Object.entries(ERROR_MESSAGES).map(([code, text]) => [`errors.${code}`, text]),
  );
}

export { isTyped };
