import { useEffect, useSyncExternalStore, createContext, use, type ReactNode } from 'react';
import {
  formatBytes,
  formatDate,
  formatDuration,
  formatList,
  formatMoney,
  formatNumber,
  formatPercent,
  formatRelative,
  formatUnit,
  parseDecimal,
  type DateStyle,
  type MoneyDisplay,
} from '@commerce/messages/runtime';
import { Translator } from '@commerce/messages/runtime';
import {
  formatMessage,
  type MessageDescriptor,
  type MessageParams,
  type Translate,
} from './messages';
import type { I18nRuntime, I18nSnapshot } from './runtime';

/** The part of the runtime React reads: any object with this shape works (tests, storybooks). */
type Store = Pick<I18nRuntime, 'subscribe' | 'getSnapshot'> &
  Partial<Pick<I18nRuntime, 'ensureNamespaces'>>;

// Without a runtime the English sources render through the same ICU formatter, so plurals work.
const english = new Translator({ locale: 'en', lookup: () => undefined });
const translateEnglish: Translate = (message: MessageDescriptor, params?: MessageParams) => {
  try {
    return english.t(message, params);
  } catch {
    return formatMessage(message, params);
  }
};

const ENGLISH: I18nSnapshot = {
  language: 'en',
  direction: 'ltr',
  formatting: { locale: 'en' },
  t: translateEnglish,
  revision: 0,
  debug: false,
};
const englishStore: Store = {
  subscribe: () => () => undefined,
  getSnapshot: () => ENGLISH,
};

const I18nContext = createContext<{ store: Store; runtime: I18nRuntime | null }>({
  store: englishStore,
  runtime: null,
});

type I18nProviderProps = {
  /** The dashboard runtime (F26.3). Without it the UI is English. */
  runtime?: I18nRuntime;
  /** Replaces the translate function; for tests that want a fixed one. */
  translate?: Translate;
  children: ReactNode;
};

/** Holds the UI language of the dashboard: texts, direction and formats follow the runtime. */
export function I18nProvider({ runtime, translate, children }: I18nProviderProps) {
  const store: Store =
    runtime ??
    (translate === undefined
      ? englishStore
      : { subscribe: englishStore.subscribe, getSnapshot: () => ({ ...ENGLISH, t: translate }) });
  return <I18nContext value={{ store, runtime: runtime ?? null }}>{children}</I18nContext>;
}

function useSnapshot(): I18nSnapshot {
  const { store } = use(I18nContext);
  return useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
}

/** `const t = useT(); t(messages.title)` — the only way text reaches the screen. */
export function useT(): Translate {
  return useSnapshot().t;
}

/** Language, direction and the runtime's controls. */
export function useI18n() {
  const snapshot = useSnapshot();
  const { runtime } = use(I18nContext);
  return {
    language: snapshot.language,
    direction: snapshot.direction,
    debug: snapshot.debug,
    runtime,
  };
}

/**
 * Loads the message namespaces a screen needs (§5.2 `load = route`). Text shows its English
 * source until they arrive, then updates in place.
 */
export function useNamespaces(namespaces: readonly string[]): void {
  const { runtime } = use(I18nContext);
  const key = namespaces.join(',');
  useEffect(() => {
    // Synchronizes with the catalog CDN, an external system (05 §2 allowed use).
    void runtime?.ensureNamespaces(key.split(',').filter((ns) => ns !== ''));
  }, [runtime, key]);
}

/** The F26 §6.4 formatting library bound to the viewer's formatting locale and time zone. */
export function useFormat() {
  const { formatting } = useSnapshot();
  return {
    number: (value: number | string, options?: Intl.NumberFormatOptions) =>
      formatNumber(value, formatting, options),
    percent: (fraction: number) => formatPercent(fraction, formatting),
    money: (amount: number | string, currency: string, display?: MoneyDisplay) =>
      formatMoney(amount, currency, formatting, display),
    date: (value: Date | string | number, style?: DateStyle) =>
      formatDate(value, formatting, 'date', style),
    time: (value: Date | string | number, style?: DateStyle) =>
      formatDate(value, formatting, 'time', style),
    dateTime: (value: Date | string | number, style?: DateStyle) =>
      formatDate(value, formatting, 'datetime', style),
    relative: (value: Date | string | number) => formatRelative(value, formatting),
    list: (items: readonly string[]) => formatList(items, formatting),
    unit: (value: number, unit: string) => formatUnit(value, unit, formatting),
    bytes: (bytes: number) => formatBytes(bytes, formatting),
    duration: (seconds: number) => formatDuration(seconds, formatting),
    /** Typed input to the canonical `.` decimal string, `undefined` when not a number (BR-F26-31). */
    parseDecimal: (input: string) => parseDecimal(input, formatting),
  };
}
