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

export type LocalesDependencies = { audit: AuditWriter; limits: LocaleLimits };
