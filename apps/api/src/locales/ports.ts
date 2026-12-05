import type { AuditWriter } from '../audit/ports.js';

/** F03 entitlement `locales.max` (BR-F05-31); the environment holds at most 50 either way. */
export interface LocaleLimits {
  maxLocales(): Promise<number | null>;
}
export class UnlimitedLocales implements LocaleLimits {
  maxLocales(): Promise<null> {
    return Promise.resolve(null);
  }
}

export const MAX_ENVIRONMENT_LOCALES = 50;

/** F05 §8.8: what the default-locale change needs from the translation model (F05.9). */
export interface DefaultLocaleSwap {
  /** Percent translated per gate entity type of the language; null when the type has nothing to translate. */
  coverage(locale: string): Promise<Record<string, number | null>>;
  /** Swaps base values and translations for every entity type; returns the entities moved per type. */
  swap(options: {
    environmentId: string;
    actor: { type: string; id: string | null };
    from: string;
    to: string;
    markExistingUpToDate: boolean;
  }): Promise<Record<string, number>>;
}
export class NoDefaultLocaleSwap implements DefaultLocaleSwap {
  coverage(): Promise<Record<string, number | null>> {
    return Promise.resolve({});
  }
  swap(): Promise<Record<string, number>> {
    return Promise.resolve({});
  }
}

export type LocalesDependencies = {
  audit: AuditWriter;
  limits: LocaleLimits;
  swap: DefaultLocaleSwap;
};
