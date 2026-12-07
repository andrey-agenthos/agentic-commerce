import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';

/** BR-F04-74: the ranges a webhook may never reach. */

function ipv4Parts(ip: string): number[] | null {
  const parts = ip.split('.').map(Number);
  return parts.length === 4 && parts.every((n) => Number.isInteger(n) && n >= 0 && n <= 255)
    ? parts
    : null;
}

function blockedV4(parts: number[]): boolean {
  const [a, b] = parts as [number, number, number, number];
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) || // CGNAT
    (a === 169 && b === 254) || // link-local, cloud metadata
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 192 && b === 0 && parts[2] === 0) ||
    (a === 198 && (b === 18 || b === 19)) || // benchmarking, platform-internal
    a >= 224 // multicast, reserved, broadcast
  );
}

/** True for an address in a private, loopback, link-local, CGNAT, multicast or internal range. */
export function isBlockedAddress(ip: string): boolean {
  const version = isIP(ip);
  if (version === 4) return blockedV4(ipv4Parts(ip) ?? [0, 0, 0, 0]);
  if (version === 6) {
    const lower = ip.toLowerCase();
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(lower);
    if (mapped) return isBlockedAddress(mapped[1] as string);
    return (
      lower === '::' ||
      lower === '::1' ||
      /^f[cd]/.test(lower) || // unique local
      /^fe[89ab]/.test(lower) || // link-local
      lower.startsWith('ff') // multicast
    );
  }
  return true;
}

export type HostResolver = (host: string) => Promise<string[]>;

export const systemResolver: HostResolver = async (host) =>
  (await lookup(host, { all: true })).map((entry) => entry.address);

export class SsrfBlockedError extends Error {
  override readonly name = 'SsrfBlockedError';
  constructor(
    readonly address: string | null,
    message: string,
  ) {
    super(message);
  }
}

/** Resolves the host and returns the address to connect to; throws when any answer is blocked. */
export async function resolveSafeAddress(url: URL, resolve: HostResolver): Promise<string> {
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const addresses = isIP(host) ? [host] : await resolve(host);
  if (addresses.length === 0) throw new SsrfBlockedError(null, 'The host does not resolve.');
  for (const address of addresses) {
    if (isBlockedAddress(address)) {
      throw new SsrfBlockedError(address, `${host} resolves to a blocked address.`);
    }
  }
  return addresses[0] as string;
}

/** Create-time check of a target URL (no DNS): scheme and literal hosts. */
export function checkTargetUrl(
  value: string,
  options: { allowHttp: boolean },
): 'ok' | 'not_a_url' | 'scheme' | 'blocked_host' | 'too_long' {
  if (value.length > 2048) return 'too_long';
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return 'not_a_url';
  }
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && options.allowHttp))
    return 'scheme';
  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.internal')) {
    return 'blocked_host';
  }
  if (isIP(host) && isBlockedAddress(host)) return 'blocked_host';
  return 'ok';
}
