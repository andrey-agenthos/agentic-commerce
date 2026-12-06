import type { authSignInPassword } from '@commerce/contracts';
import type { z } from 'zod';
import { csrfStore } from '../../../shared/session/csrf';

export type SignInResult = z.output<typeof authSignInPassword.output>;

/** Keeps the CSRF token of a new session in memory (06 AU-13); every sign-in path calls this. */
export function rememberSession(result: SignInResult): void {
  if (result.csrf_token) csrfStore.set(result.csrf_token);
}
