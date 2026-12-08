import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { isIP } from 'node:net';

export type SendRequest = {
  url: URL;
  /** The address the host resolved to and passed the SSRF check; the connection goes there. */
  address: string;
  headers: Record<string, string>;
  body: string;
  timeoutMs: number;
  /** How much of the response body is read; default 4 KB (async deliveries ignore the body). */
  maxResponseBytes?: number;
};

export type SendResult = { status: number; headers: Record<string, string>; body: string };

/** Transport error with the §5.12 `error_kind`. */
export class SendError extends Error {
  override readonly name = 'SendError';
  constructor(
    readonly kind: 'timeout' | 'connection' | 'dns' | 'tls' | 'invalid_response',
    message: string,
  ) {
    super(message);
  }
}

export type Sender = (request: SendRequest) => Promise<SendResult>;

const MAX_RESPONSE_BYTES = 4096;

/**
 * Sends one POST. The socket connects to the pre-checked `address` (so a second DNS answer cannot
 * redirect it), redirects are not followed (BR-F04-73) and only the first 4 KB of the body is read
 * (`maxResponseBytes` for sync extension calls, whose answer is the body).
 */
export const httpSend: Sender = (req) =>
  new Promise<SendResult>((resolve, reject) => {
    const limit = req.maxResponseBytes ?? MAX_RESPONSE_BYTES;
    const secure = req.url.protocol === 'https:';
    const host = req.url.hostname.replace(/^\[|\]$/g, '');
    const request = (secure ? httpsRequest : httpRequest)(
      {
        protocol: req.url.protocol,
        hostname: host,
        port: req.url.port || (secure ? 443 : 80),
        path: `${req.url.pathname}${req.url.search}`,
        method: 'POST',
        headers: { ...req.headers, 'content-length': String(Buffer.byteLength(req.body)) },
        timeout: req.timeoutMs,
        ...(secure && !isIP(host) ? { servername: host } : {}),
        lookup: (_host, options, callback) => {
          const family = isIP(req.address);
          // Node asks for every address when `autoSelectFamily` is on.
          if ((options as { all?: boolean }).all) {
            (callback as (e: null, list: { address: string; family: number }[]) => void)(null, [
              { address: req.address, family },
            ]);
          } else {
            (callback as (e: null, address: string, family: number) => void)(
              null,
              req.address,
              family,
            );
          }
        },
      },
      (response) => {
        const chunks: Buffer[] = [];
        let size = 0;
        response.on('data', (chunk: Buffer) => {
          if (size < limit) chunks.push(chunk);
          size += chunk.length;
          if (size > limit * 4) response.destroy();
        });
        const finish = () => {
          const headers: Record<string, string> = {};
          for (const [key, value] of Object.entries(response.headers).slice(0, 30)) {
            headers[key] = (Array.isArray(value) ? value.join(', ') : (value ?? '')).slice(0, 256);
          }
          resolve({
            status: response.statusCode ?? 0,
            headers,
            body: Buffer.concat(chunks).subarray(0, limit).toString('utf8'),
          });
        };
        response.on('end', finish);
        response.on('close', finish);
        response.on('error', () => undefined);
      },
    );
    request.on('timeout', () => {
      request.destroy(new SendError('timeout', 'The request timed out.'));
    });
    request.on('error', (error: Error & { code?: string }) => {
      if (error instanceof SendError) reject(error);
      else if (error.code === 'ENOTFOUND') reject(new SendError('dns', error.message));
      else if (error.code && /CERT|TLS|SSL|DEPTH|SELF_SIGNED/.test(error.code))
        reject(new SendError('tls', error.message));
      else reject(new SendError('connection', error.message));
    });
    request.end(req.body);
  });
