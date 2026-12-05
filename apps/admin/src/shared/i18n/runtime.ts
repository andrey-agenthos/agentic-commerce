// F26.3 dashboard i18n runtime: catalogs from the published manifest, lazy namespaces, fallback to
// the English source compiled into the code, terminology overrides, pseudo-locales and a language
// switch that swaps everything at once without a reload. Framework-free; `i18n-provider.tsx`
// connects it to React.
import type { UiI18nBootstrap } from '@commerce/contracts';
import type { Manifest } from '@commerce/messages/catalog';
import { pseudoLocalize } from '@commerce/messages/pseudo';
import { Translator, type FormatOptions } from '@commerce/messages/runtime';
import {
  formatMessage,
  type MessageDescriptor,
  type MessageParams,
  type Translate,
} from './messages';

/** Namespaces needed before the first paint (F26 §5.2 `load = eager`). */
export const EAGER_NAMESPACES = ['shell', 'errors', 'enums_core'] as const;
const PSEUDO_LOCALES: readonly string[] = ['en-XA', 'ar-XB'];
const MISSING_SAMPLE_RATE = 0.01;

/** Where the runtime reads catalogs from; the default implementation uses `fetch`. */
export interface CatalogSource {
  manifest(url: string): Promise<Manifest>;
  namespace(url: string): Promise<Readonly<Record<string, string>>>;
}

export type BootstrapSource = Pick<
  UiI18nBootstrap,
  | 'ui_language'
  | 'formatting_locale'
  | 'timezone'
  | 'direction'
  | 'manifest_url'
  | 'platform_version'
  | 'overrides'
  | 'fallback_chain'
  | 'numbering_system'
>;

/** Everything a component needs to render and format in the current language. */
export type I18nSnapshot = {
  readonly language: string;
  readonly direction: 'ltr' | 'rtl';
  readonly formatting: FormatOptions;
  readonly t: Translate;
  /** Bumps on every change, so consumers can tell snapshots apart. */
  readonly revision: number;
  readonly debug: boolean;
};

export type I18nRuntimeOptions = {
  source: CatalogSource;
  /** Receives sampled (1 %) `i18n.missing_key` events (BR-F26-21). */
  onMissingKey?: (key: string, language: string) => void;
  /** Debug mode is available (non-production or staff, §12.7). */
  allowDebug?: boolean;
  /** The document whose `lang` and `dir` follow the language. */
  document?: Pick<Document, 'documentElement'>;
  random?: () => number;
};

/** What served a message, for debug mode. */
export type MessageOrigin = 'override' | 'translation' | 'english';

function compose(
  namespaces: ReadonlyMap<string, Readonly<Record<string, string>>>,
): Record<string, string> {
  const merged: Record<string, string> = {};
  for (const messages of namespaces.values()) Object.assign(merged, messages);
  return merged;
}

export class I18nRuntime {
  readonly #options: I18nRuntimeOptions;
  readonly #listeners = new Set<() => void>();
  #manifest: Manifest | undefined;
  #namespaces = new Map<string, Readonly<Record<string, string>>>();
  /** Namespaces screens asked for, also before the manifest was known. */
  readonly #requested = new Set<string>();
  #overrides: Readonly<Record<string, string>> = {};
  #bootstrap: BootstrapSource | undefined;
  #debug = false;
  #generation = 0;
  #revision = 0;
  #snapshot: I18nSnapshot;

  constructor(options: I18nRuntimeOptions) {
    this.#options = options;
    this.#snapshot = this.#build('en', 'ltr', { locale: 'en' }, {});
  }

  // ---------------------------------------------------------------------------------------
  // External store (React `useSyncExternalStore`)

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  readonly getSnapshot = (): I18nSnapshot => this.#snapshot;

  #publish(snapshot: I18nSnapshot): void {
    this.#snapshot = snapshot;
    const root = (this.#options.document ?? document).documentElement;
    root.lang = snapshot.language;
    root.dir = snapshot.direction;
    for (const listener of this.#listeners) listener();
  }

  #build(
    language: string,
    direction: 'ltr' | 'rtl',
    formatting: FormatOptions,
    messages: Readonly<Record<string, string>>,
  ): I18nSnapshot {
    const random = this.#options.random ?? Math.random;
    const pseudo = PSEUDO_LOCALES.includes(language);
    const translator = new Translator({
      locale: language,
      formattingLocale: formatting.locale,
      ...(formatting.timeZone === undefined ? {} : { timeZone: formatting.timeZone }),
      lookup: (key) => this.#overrides[key] ?? messages[key],
      ...(pseudo ? { transformSource: (source: string) => pseudoLocalize(language, source) } : {}),
      onMissing: (key) => {
        if (random() < MISSING_SAMPLE_RATE) this.#options.onMissingKey?.(key, language);
      },
    });
    const debug = this.#debug;
    const t: Translate = (message: MessageDescriptor, params?: MessageParams) => {
      let text: string;
      try {
        text = translator.t(message, params);
      } catch {
        // A text that does not fit its params must not take the page down: show the English
        // source with the placeholders it could fill (the stub's behaviour).
        text = formatMessage(message, params);
      }
      return debug ? `⟦${message.key}⟧ ${text}` : text;
    };
    return {
      language,
      direction,
      formatting,
      t,
      revision: ++this.#revision,
      debug,
    };
  }

  #rebuild(): void {
    const current = this.#snapshot;
    this.#publish(
      this.#build(
        current.language,
        current.direction,
        current.formatting,
        compose(this.#namespaces),
      ),
    );
  }

  // ---------------------------------------------------------------------------------------
  // Language

  /**
   * Switches to the language of `bootstrap` (`ui_i18n.bootstrap`): loads the eager namespaces and
   * every namespace already in use, then swaps language, direction, formats and texts together.
   * A failure leaves the previous language in place and rejects. Mounted components keep their
   * state, so an unsaved form survives the switch (AC-F26-03).
   */
  async apply(bootstrap: BootstrapSource): Promise<void> {
    const generation = ++this.#generation;
    const wanted = new Set<string>([
      ...EAGER_NAMESPACES,
      ...this.#requested,
      ...this.#namespaces.keys(),
    ]);
    let manifest: Manifest | undefined;
    let loaded = new Map<string, Readonly<Record<string, string>>>();
    if (bootstrap.manifest_url !== null) {
      manifest = await this.#options.source.manifest(bootstrap.manifest_url);
      loaded = await this.#load(manifest, wanted);
    }
    // A newer switch started meanwhile: its result wins.
    if (generation !== this.#generation) return;
    this.#manifest = manifest;
    this.#namespaces = loaded;
    this.#bootstrap = bootstrap;
    const formatting: FormatOptions = {
      locale: formattingLocale(bootstrap),
      ...(bootstrap.timezone === null ? {} : { timeZone: bootstrap.timezone }),
    };
    this.#publish(
      this.#build(bootstrap.ui_language, bootstrap.direction, formatting, compose(loaded)),
    );
  }

  async #load(
    manifest: Manifest,
    namespaces: Iterable<string>,
  ): Promise<Map<string, Readonly<Record<string, string>>>> {
    const out = new Map<string, Readonly<Record<string, string>>>();
    await Promise.all(
      [...namespaces].map(async (namespace) => {
        const entry = manifest.namespaces[namespace];
        if (entry === undefined) return;
        try {
          out.set(namespace, await this.#options.source.namespace(entry.url));
        } catch (error) {
          // A namespace that cannot load shows English sources, never raw keys (BR-F26-21).
          if (!EAGER_NAMESPACES.includes(namespace as (typeof EAGER_NAMESPACES)[number])) {
            console.warn(`i18n: namespace "${namespace}" did not load`, error);
          }
        }
      }),
    );
    return out;
  }

  /** Loads the namespaces of a route on demand (§5.2 `load = route`). Safe to call repeatedly. */
  async ensureNamespaces(namespaces: readonly string[]): Promise<void> {
    for (const namespace of namespaces) this.#requested.add(namespace);
    const manifest = this.#manifest;
    const missing = namespaces.filter(
      (ns) => !this.#namespaces.has(ns) && manifest?.namespaces[ns],
    );
    if (manifest === undefined || missing.length === 0) return;
    const generation = this.#generation;
    const loaded = await this.#load(manifest, missing);
    if (generation !== this.#generation || loaded.size === 0) return;
    this.#namespaces = new Map([...this.#namespaces, ...loaded]);
    this.#rebuild();
  }

  /** Terminology overrides of the organization (F26.7): they win over the catalog (§8.2). */
  setOverrides(overrides: Readonly<Record<string, string>>): void {
    this.#overrides = overrides;
    this.#rebuild();
  }

  /** Whether `bootstrap` is for another language, formatting locale or catalog than the current one. */
  isCurrent(bootstrap: BootstrapSource): boolean {
    const have = this.#bootstrap;
    return (
      have !== undefined &&
      have.ui_language === bootstrap.ui_language &&
      have.formatting_locale === bootstrap.formatting_locale &&
      have.timezone === bootstrap.timezone &&
      have.manifest_url === bootstrap.manifest_url
    );
  }

  // ---------------------------------------------------------------------------------------
  // Debug mode (§12.7)

  setDebug(enabled: boolean): void {
    if (!(this.#options.allowDebug ?? false) || enabled === this.#debug) return;
    this.#debug = enabled;
    this.#rebuild();
  }

  /** What serves `key` right now: an override, the language's catalog, or the English source. */
  originOf(key: string): MessageOrigin {
    if (this.#overrides[key] !== undefined) return 'override';
    for (const messages of this.#namespaces.values()) if (key in messages) return 'translation';
    return 'english';
  }
}

function formattingLocale(bootstrap: BootstrapSource): string {
  // `-u-nu-latn` forces Latin digits (BR-F26-12).
  const base = bootstrap.formatting_locale;
  return bootstrap.numbering_system === null || base.includes('-u-')
    ? base
    : `${base}-u-nu-${bootstrap.numbering_system}`;
}

/** `fetch` based catalogs: the manifest is cached a minute by the CDN, namespace files forever. */
// eslint-disable-next-line no-restricted-globals -- FE-20 covers API operations; catalogs are static JSON files on the CDN, not operations.
export function fetchCatalogSource(fetchImpl: typeof fetch = fetch): CatalogSource {
  const json = async <T>(url: string): Promise<T> => {
    const response = await fetchImpl(url);
    if (!response.ok) throw new Error(`Catalog request failed: ${String(response.status)} ${url}`);
    return (await response.json()) as T;
  };
  return {
    manifest: (url) => json<Manifest>(url),
    namespace: async (url) => (await json<{ messages: Record<string, string> }>(url)).messages,
  };
}
