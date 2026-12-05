import { callOperation, type ApiClientOptions } from '@commerce/api-client';
import { authSignInPassword, authSignOut } from '@commerce/contracts';
import { mutationOptions } from '@tanstack/react-query';
import type { z } from 'zod';

export type SignInInput = z.input<typeof authSignInPassword.input>;

/** Sets the session cookie; the answer carries the CSRF token for later writes (06 AU-13). */
export function signInMutation(client: ApiClientOptions) {
  return mutationOptions({
    mutationFn: (input: SignInInput) => callOperation(client, authSignInPassword, input),
  });
}

/** Ends the session and clears its cookie. */
export function signOutMutation(client: ApiClientOptions) {
  return mutationOptions({
    mutationFn: () => callOperation(client, authSignOut, {}),
  });
}
