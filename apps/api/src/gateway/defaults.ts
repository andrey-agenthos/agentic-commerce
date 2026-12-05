import { ApiError } from '@commerce/contracts';
import type {
  AuthRequest,
  Authenticator,
  EntitlementReader,
  EnvironmentResolver,
  Principal,
} from './ports.js';

/**
 * Until F04.2 there is no credential to check, so nothing is authenticated and no operation can
 * run. Refusing is the safe default; tests and F04.2 supply the real one.
 */
export class DenyAllAuthenticator implements Authenticator {
  authenticate(request: AuthRequest): Promise<Principal> {
    const reason = request.headers['authorization'] === undefined ? 'missing' : 'invalid_token';
    return Promise.reject(new ApiError({ code: 'UNAUTHENTICATED', details: { reason } }));
  }
}

/** For tests and bare runs: no environment is known (the real resolver is `DatabaseEnvironmentResolver`). */
export class NoEnvironmentResolver implements EnvironmentResolver {
  byHost(): Promise<null> {
    return Promise.resolve(null);
  }

  byId(): Promise<null> {
    return Promise.resolve(null);
  }
}

/** Until F03 exists no organization has entitlements, so every one gets the Starter limits (14.2). */
export class StarterEntitlements implements EntitlementReader {
  number(): Promise<undefined> {
    return Promise.resolve(undefined);
  }
}
