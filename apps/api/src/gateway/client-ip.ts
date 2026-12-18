import { isIP } from 'node:net';
import { ApiError, type Surface } from '@commerce/contracts';
import type { Principal } from './ports.js';

/** The shopper's address, sent by a storefront server on their behalf (F04 BR-F04-10a). */
export const SHOPPER_IP_HEADER = 'X-Shopper-IP';

/** Keys only a server holds (BR-F04-11 keeps them out of browsers): they may name the shopper. */
const SERVER_KEYS: ReadonlySet<Principal['credentialType']> = new Set(['secret', 'restricted']);

/**
 * The client address that per-IP limits, F14 abuse counters and session records use. A
 * server-side storefront calls with a secret or restricted key, so every shopper would share the
 * server's address; it names the shopper in `X-Shopper-IP`, which the gateway trusts from those
 * keys on the Storefront API only. A publishable key lives in the browser, so its header is
 * ignored and the connection address counts.
 */
export function clientIp(input: {
  surface: Surface;
  principal: Principal;
  connectionIp: string;
  shopperIp: string | undefined;
}): string {
  const { shopperIp } = input;
  if (shopperIp === undefined || input.surface !== 'storefront') return input.connectionIp;
  if (!SERVER_KEYS.has(input.principal.credentialType)) return input.connectionIp;
  const address = shopperIp.trim();
  if (isIP(address) === 0) {
    throw new ApiError({
      code: 'INVALID',
      field: SHOPPER_IP_HEADER,
      details: { reason: 'must_be_an_ipv4_or_ipv6_address' },
    });
  }
  return address;
}

/**
 * A storefront server's own call (BR-F04-10b): a Storefront request with a server key that names
 * no shopper. It takes the key's server bucket instead of the per-IP bucket of the server address.
 */
export function isServerCall(input: {
  surface: Surface;
  principal: Principal;
  shopperIp: string | undefined;
}): boolean {
  return (
    input.surface === 'storefront' &&
    input.shopperIp === undefined &&
    SERVER_KEYS.has(input.principal.credentialType)
  );
}
