import { createHmac } from 'node:crypto';

export function parseCookies(header: string | undefined): Record<string, string> {
  const cookies: Record<string, string> = {};
  for (const part of (header ?? '').split(';')) {
    const index = part.indexOf('=');
    if (index < 1) continue;
    const name = part.slice(0, index).trim();
    const value = part.slice(index + 1).trim();
    try {
      cookies[name] ??= decodeURIComponent(value);
    } catch {
      // A malformed value is ignored, like a cookie that is not there.
    }
  }
  return cookies;
}

export type CookieOptions = {
  /** Seconds. Without it the cookie ends with the browser session. */
  maxAge?: number;
  secure: boolean;
};

/** `HttpOnly; SameSite=Lax; Path=/`, plus `Secure` over HTTPS. No `Domain`, so `__Host-` holds (AU-14). */
export function serializeCookie(name: string, value: string, options: CookieOptions): string {
  const parts = [`${name}=${encodeURIComponent(value)}`, 'Path=/', 'HttpOnly', 'SameSite=Lax'];
  if (options.maxAge !== undefined) parts.splice(1, 0, `Max-Age=${String(options.maxAge)}`);
  if (options.secure) parts.push('Secure');
  return parts.join('; ');
}

export function clearCookie(name: string, options: { secure: boolean }): string {
  return serializeCookie(name, '', { maxAge: 0, secure: options.secure });
}

/**
 * The value Better Auth expects in its session cookie: the token, a dot and the base64 HMAC-SHA256
 * of the token under the auth secret. test/staff-auth.test.ts proves `auth.api.getSession` accepts
 * it, so an upgrade that changes the format fails there (06 AU-06).
 */
export function signCookieValue(value: string, secret: string): string {
  return `${value}.${createHmac('sha256', secret).update(value).digest('base64')}`;
}
