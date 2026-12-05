import { createContext, use, type ReactNode } from 'react';
import { formatMessage, type Translate } from './messages';

const I18nContext = createContext<Translate>(formatMessage);

type I18nProviderProps = { translate?: Translate; children: ReactNode };

/** Holds the translate function of the UI language (F26.3 supplies the real runtime). */
export function I18nProvider({ translate = formatMessage, children }: I18nProviderProps) {
  return <I18nContext value={translate}>{children}</I18nContext>;
}

/** `const t = useT(); t(messages.title)` — the only way text reaches the screen. */
export function useT(): Translate {
  return use(I18nContext);
}
