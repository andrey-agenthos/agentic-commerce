// F30 §14 Security / PCI: the page's Content-Security-Policy. Scripts run only with the nonce
// of the request (Next.js adds it to its own scripts), no script outside script-inventory.ts, and
// the page cannot be framed. Forms may post to any https origin: the card payment redirects to
// the PSP's hosted page with a POST form (§8.5, Monri WebPay). Styles allow inline attributes
// because the theme of `config_get` is applied as CSS properties on the page.

/** Browsers post what the policy blocked here (PCI DSS 11.6.1, src/app/api/csp-report). */
export const CSP_REPORT_PATH = '/api/csp-report';

/** A fresh nonce per request (base64 of 16 random bytes). */
export function newNonce(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return btoa(String.fromCharCode(...bytes));
}

export function contentSecurityPolicy(nonce: string, development: boolean): string {
  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${development ? " 'unsafe-eval'" : ''}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' https: data: blob:",
    "font-src 'self'",
    "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self' https:",
    "frame-ancestors 'none'",
    `report-uri ${CSP_REPORT_PATH}`,
    ...(development ? [] : ['upgrade-insecure-requests']),
  ].join('; ');
}
