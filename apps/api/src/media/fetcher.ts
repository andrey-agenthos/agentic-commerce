import { lookup } from 'node:dns/promises';
import { request as httpRequest, type IncomingMessage } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { isIP } from 'node:net';

/**
 * F09.8 §8.1.6 / BR-F09-35: the only way the media module fetches a URL a user gave it. Every hop
 * (the URL and each redirect) is checked: http/https, ports 80/443/8080/8443, no credentials, and
 * the host must resolve only to public addresses. The connection is then pinned to the address
 * that was checked, so a DNS answer that changes between check and connect (rebinding) cannot
 * reach a private network.
 */

export type FetchErrorCode = 'URL_NOT_ALLOWED' | 'URL_FETCH_FAILED' | 'FILE_TOO_LARGE';

export class UrlFetchError extends Error {
  constructor(
    readonly code: FetchErrorCode,
    readonly reason: string,
    readonly details: Record<string, unknown> = {},
  ) {
    super(`${code}: ${reason}`);
  }
}

export type FetchedFile = {
  bytes: Uint8Array;
  /** The URL after redirects. */
  finalUrl: string;
  contentType: string | null;
  /** From `Content-Disposition`, else the last path segment; null when neither gives one. */
  filename: string | null;
};

export type FetchOptions = {
  maxBytes: number;
  headers?: Record<string, string>;
};

export interface UrlFetcher {
  /** Throws `UrlFetchError(URL_NOT_ALLOWED)` without connecting when the URL may not be fetched. */
  check(url: string): Promise<void>;
  fetch(url: string, options: FetchOptions): Promise<FetchedFile>;
}

export type Resolved = { address: string; family: 4 | 6 };
export type Resolver = (hostname: string) => Promise<Resolved[]>;

export type TransportResponse = {
  status: number;
  headers: Record<string, string | undefined>;
  body: AsyncIterable<Uint8Array>;
  /** Stops reading the body (the size cap was hit, or the answer is a redirect). */
  close(): void;
};
/** Opens one HTTP request to `address` (already vetted), sending `url.hostname` as Host and SNI. */
export type Transport = (input: {
  url: URL;
  address: Resolved;
  headers: Record<string, string>;
  signal: AbortSignal;
}) => Promise<TransportResponse>;

export const ALLOWED_PORTS: ReadonlySet<number> = new Set([80, 443, 8080, 8443]);
export const MAX_REDIRECTS = 5;
export const MAX_RETRIES_429 = 3;
export const CONNECT_TIMEOUT_MS = 30_000;
export const TOTAL_TIMEOUT_MS = 10 * 60_000;

// --- address ranges --------------------------------------------------------------------------

function ipv4ToInt(ip: string): number {
  return ip.split('.').reduce((acc, part) => acc * 256 + Number(part), 0);
}

const V4_BLOCKED: readonly [string, number][] = [
  ['0.0.0.0', 8], // "this" network
  ['10.0.0.0', 8], // RFC 1918
  ['100.64.0.0', 10], // carrier-grade NAT
  ['127.0.0.0', 8], // loopback
  ['169.254.0.0', 16], // link-local, cloud metadata (169.254.169.254)
  ['172.16.0.0', 12], // RFC 1918
  ['192.0.0.0', 24], // IETF protocol assignments
  ['192.0.2.0', 24], // TEST-NET-1
  ['192.88.99.0', 24], // 6to4 relay
  ['192.168.0.0', 16], // RFC 1918
  ['198.18.0.0', 15], // benchmarking
  ['198.51.100.0', 24], // TEST-NET-2
  ['203.0.113.0', 24], // TEST-NET-3
  ['224.0.0.0', 4], // multicast
  ['240.0.0.0', 4], // reserved, broadcast
];

function v4Public(ip: string): boolean {
  const value = ipv4ToInt(ip);
  return !V4_BLOCKED.some(([base, bits]) => {
    const size = 2 ** (32 - bits);
    const start = ipv4ToInt(base);
    return value >= start && value < start + size;
  });
}

/** Expands an IPv6 address to its eight 16-bit groups. */
function v6Groups(ip: string): number[] {
  let text = ip.toLowerCase();
  const zone = text.indexOf('%');
  if (zone >= 0) text = text.slice(0, zone);
  // A trailing dotted IPv4 (::ffff:1.2.3.4) becomes two groups.
  const dotted = /(\d+\.\d+\.\d+\.\d+)$/.exec(text);
  if (dotted?.[1]) {
    const v4 = ipv4ToInt(dotted[1]);
    text = `${text.slice(0, -dotted[1].length)}${(v4 >>> 16).toString(16)}:${(v4 & 0xffff).toString(16)}`;
  }
  const [head = '', tail] = text.split('::');
  const left = head === '' ? [] : head.split(':');
  const right = tail === undefined || tail === '' ? [] : tail.split(':');
  const fill = tail === undefined ? 0 : 8 - left.length - right.length;
  return [...left, ...Array<string>(fill).fill('0'), ...right].map((group) =>
    Number.parseInt(group, 16),
  );
}

function v6Public(ip: string): boolean {
  const g = v6Groups(ip);
  if (g.length !== 8 || g.some((part) => Number.isNaN(part))) return false;
  const [a = 0, b = 0, , , , f = 0, x = 0, y = 0] = g;
  const embeddedV4 = `${String(x >>> 8)}.${String(x & 0xff)}.${String(y >>> 8)}.${String(y & 0xff)}`;
  const zeroPrefix = g.slice(0, 5).every((part) => part === 0);
  if (zeroPrefix && f === 0xffff) return v4Public(embeddedV4); // IPv4-mapped
  if (zeroPrefix && f === 0) return false; // ::, ::1 and the deprecated IPv4-compatible range
  if (a === 0x64 && b === 0xff9b) return v4Public(embeddedV4); // NAT64
  if ((a & 0xfe00) === 0xfc00) return false; // unique local fc00::/7 (incl. fd00:ec2::254)
  if ((a & 0xffc0) === 0xfe80) return false; // link-local fe80::/10
  if ((a & 0xff00) === 0xff00) return false; // multicast
  if (a === 0x2001 && b === 0x0db8) return false; // documentation
  if (a === 0x2002) return false; // 6to4 can tunnel to any IPv4
  if (a === 0x2001 && b === 0) return false; // Teredo
  return true;
}

/** BR-F09-35: true only for a globally routable unicast address. */
export function isPublicAddress(ip: string): boolean {
  const family = isIP(ip);
  if (family === 4) return v4Public(ip);
  if (family === 6) return v6Public(ip);
  return false;
}

// --- URL checks ----------------------------------------------------------------------------

function parse(url: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new UrlFetchError('URL_NOT_ALLOWED', 'invalid_url');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new UrlFetchError('URL_NOT_ALLOWED', 'scheme', { scheme: parsed.protocol });
  }
  if (parsed.username !== '' || parsed.password !== '') {
    throw new UrlFetchError('URL_NOT_ALLOWED', 'credentials');
  }
  const port = parsed.port === '' ? (parsed.protocol === 'https:' ? 443 : 80) : Number(parsed.port);
  if (!ALLOWED_PORTS.has(port)) throw new UrlFetchError('URL_NOT_ALLOWED', 'port', { port });
  if (url.length > 2048) throw new UrlFetchError('URL_NOT_ALLOWED', 'too_long');
  return parsed;
}

const defaultResolver: Resolver = async (hostname) => {
  const answers = await lookup(hostname, { all: true, order: 'verbatim' });
  return answers.map((answer) => ({
    address: answer.address,
    family: answer.family === 6 ? 6 : 4,
  }));
};

const defaultTransport: Transport = ({ url, address, headers, signal }) =>
  new Promise((resolve, reject) => {
    const send = url.protocol === 'https:' ? httpsRequest : httpRequest;
    const req = send(
      url,
      {
        method: 'GET',
        headers,
        signal,
        timeout: CONNECT_TIMEOUT_MS,
        // Connect to the vetted address only; the hostname still goes into Host and SNI.
        lookup: (_hostname, _options, callback) => {
          callback(null, address.address, address.family);
        },
      },
      (res: IncomingMessage) => {
        const flat: Record<string, string | undefined> = {};
        for (const [name, value] of Object.entries(res.headers)) {
          flat[name] = Array.isArray(value) ? value.join(', ') : value;
        }
        resolve({
          status: res.statusCode ?? 0,
          headers: flat,
          body: res,
          close: () => {
            res.destroy();
          },
        });
      },
    );
    req.on('timeout', () => {
      req.destroy(new Error('connect_timeout'));
    });
    req.on('error', reject);
    req.end();
  });

function filenameOf(url: URL, disposition: string | undefined): string | null {
  const quoted = disposition ? /filename\*?=(?:UTF-8'')?"?([^";]+)"?/i.exec(disposition) : null;
  if (quoted?.[1]) {
    try {
      return decodeURIComponent(quoted[1]).split(/[\\/]/).pop() ?? null;
    } catch {
      return quoted[1];
    }
  }
  const last = url.pathname
    .split('/')
    .filter((part) => part !== '')
    .pop();
  if (!last) return null;
  try {
    return decodeURIComponent(last);
  } catch {
    return last;
  }
}

export type SafeUrlFetcherOptions = {
  resolve?: Resolver;
  transport?: Transport;
  sleep?: (ms: number) => Promise<void>;
  totalTimeoutMs?: number;
};

export class SafeUrlFetcher implements UrlFetcher {
  readonly #resolve: Resolver;
  readonly #transport: Transport;
  readonly #sleep: (ms: number) => Promise<void>;
  readonly #totalTimeoutMs: number;

  constructor(options: SafeUrlFetcherOptions = {}) {
    this.#resolve = options.resolve ?? defaultResolver;
    this.#transport = options.transport ?? defaultTransport;
    this.#sleep =
      options.sleep ??
      ((ms) =>
        new Promise((resolve) => {
          setTimeout(resolve, ms);
        }));
    this.#totalTimeoutMs = options.totalTimeoutMs ?? TOTAL_TIMEOUT_MS;
  }

  /** The checked URL and the address to connect to. */
  async #vet(url: string): Promise<{ parsed: URL; address: Resolved }> {
    const parsed = parse(url);
    const host = parsed.hostname.replace(/^\[|\]$/g, '');
    let answers: Resolved[];
    if (isIP(host) !== 0) {
      answers = [{ address: host, family: isIP(host) === 6 ? 6 : 4 }];
    } else {
      try {
        answers = await this.#resolve(host);
      } catch {
        throw new UrlFetchError('URL_FETCH_FAILED', 'dns', { host });
      }
    }
    if (answers.length === 0) throw new UrlFetchError('URL_FETCH_FAILED', 'dns', { host });
    // Every answer must be public: a name with one private address is refused outright.
    const blocked = answers.find((answer) => !isPublicAddress(answer.address));
    if (blocked) {
      throw new UrlFetchError('URL_NOT_ALLOWED', 'private_address', {
        host,
        address: blocked.address,
      });
    }
    const [address] = answers;
    if (!address) throw new UrlFetchError('URL_FETCH_FAILED', 'dns', { host });
    return { parsed, address };
  }

  async check(url: string): Promise<void> {
    await this.#vet(url);
  }

  async fetch(url: string, options: FetchOptions): Promise<FetchedFile> {
    const signal = AbortSignal.timeout(this.#totalTimeoutMs);
    let current = url;
    let redirects = 0;
    let retries = 0;
    for (;;) {
      const { parsed, address } = await this.#vet(current);
      let response: TransportResponse;
      try {
        response = await this.#transport({
          url: parsed,
          address,
          headers: { 'user-agent': 'commerce-media-import/1', ...(options.headers ?? {}) },
          signal,
        });
      } catch (error) {
        throw new UrlFetchError('URL_FETCH_FAILED', 'connect', {
          message: error instanceof Error ? error.message : 'unknown',
        });
      }
      const { status, headers } = response;
      if (status >= 300 && status < 400 && headers['location']) {
        response.close();
        redirects += 1;
        if (redirects > MAX_REDIRECTS) {
          throw new UrlFetchError('URL_FETCH_FAILED', 'too_many_redirects');
        }
        current = new URL(headers['location'], parsed).href;
        continue;
      }
      if (status === 429 && retries < MAX_RETRIES_429) {
        response.close();
        retries += 1;
        const after = Number(headers['retry-after']);
        await this.#sleep(Number.isFinite(after) ? Math.min(after, 60) * 1000 : 1000 * retries);
        continue;
      }
      if (status < 200 || status >= 300) {
        response.close();
        throw new UrlFetchError('URL_FETCH_FAILED', 'status', { status });
      }
      const declared = Number(headers['content-length']);
      if (Number.isFinite(declared) && declared > options.maxBytes) {
        response.close();
        throw new UrlFetchError('FILE_TOO_LARGE', 'content_length', {
          max_bytes: options.maxBytes,
        });
      }
      const chunks: Uint8Array[] = [];
      let total = 0;
      try {
        for await (const chunk of response.body) {
          total += chunk.byteLength;
          if (total > options.maxBytes) {
            response.close();
            throw new UrlFetchError('FILE_TOO_LARGE', 'body', { max_bytes: options.maxBytes });
          }
          chunks.push(chunk);
        }
      } catch (error) {
        if (error instanceof UrlFetchError) throw error;
        throw new UrlFetchError('URL_FETCH_FAILED', 'read', {
          message: error instanceof Error ? error.message : 'unknown',
        });
      }
      const bytes = new Uint8Array(total);
      let offset = 0;
      for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.byteLength;
      }
      return {
        bytes,
        finalUrl: parsed.href,
        contentType: headers['content-type']?.split(';')[0]?.trim() ?? null,
        filename: filenameOf(parsed, headers['content-disposition']),
      };
    }
  }
}
