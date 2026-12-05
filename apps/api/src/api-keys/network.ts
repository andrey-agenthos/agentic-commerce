import { BlockList, isIP } from 'node:net';

/**
 * `::ffff:203.0.113.5` is the IPv4 address 203.0.113.5 seen through a dual-stack socket; compare
 * it as IPv4 so an IPv4 allowlist entry matches it.
 */
function normalizeIp(ip: string): { address: string; family: 'ipv4' | 'ipv6' } | undefined {
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(ip);
  const address = mapped?.[1] ?? ip;
  const version = isIP(address);
  if (version === 0) return undefined;
  return { address, family: version === 4 ? 'ipv4' : 'ipv6' };
}

/** True when `ip` lies inside at least one CIDR block (BR-F04-10). An empty list allows everyone. */
export function ipInAllowlist(ip: string, cidrs: readonly string[] | null | undefined): boolean {
  if (!cidrs || cidrs.length === 0) return true;
  const client = normalizeIp(ip);
  if (!client) return false;
  const list = new BlockList();
  for (const entry of cidrs) {
    const [network = '', bits] = entry.split('/');
    const parsed = normalizeIp(network);
    if (!parsed) continue;
    const full = parsed.family === 'ipv4' ? 32 : 128;
    list.addSubnet(parsed.address, bits === undefined ? full : Number(bits), parsed.family);
  }
  return list.check(client.address, client.family);
}

/** `scheme://host[:port]` in lower case without a trailing slash, or undefined when it is not an origin. */
export function normalizeOrigin(value: string): string | undefined {
  try {
    const url = new URL(value);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined;
    if (url.pathname !== '/' || url.search !== '' || url.hash !== '') return undefined;
    if (url.username !== '' || url.password !== '') return undefined;
    return url.origin;
  } catch {
    return undefined;
  }
}

/** Valid CIDR text (`203.0.113.0/24` or a single address), normalized; undefined when invalid. */
export function normalizeCidr(value: string): string | undefined {
  const [network = '', bits, ...rest] = value.trim().split('/');
  if (rest.length > 0) return undefined;
  const parsed = normalizeIp(network);
  if (!parsed) return undefined;
  const max = parsed.family === 'ipv4' ? 32 : 128;
  if (bits === undefined) return `${parsed.address}/${String(max)}`;
  if (!/^\d{1,3}$/.test(bits) || Number(bits) > max) return undefined;
  return `${parsed.address}/${bits}`;
}
