import type { EnvironmentType } from '@commerce/contracts';

/** `[STAGING] Orders · Store` — non-production tabs are prefixed so they cannot be mistaken (BR-F25-05). */
export function pageTitle(input: {
  environmentType: EnvironmentType;
  page: string | null;
  store: string;
}): string {
  const prefix =
    input.environmentType === 'production' ? '' : `[${input.environmentType.toUpperCase()}] `;
  return `${prefix}${input.page === null ? input.store : `${input.page} · ${input.store}`}`;
}
