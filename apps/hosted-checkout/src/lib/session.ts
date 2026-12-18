import { createHmac, timingSafeEqual } from 'node:crypto';

// The page cookie `hco_{checkout_id}` (F30 §8.3): the redeemed context and the customer token,
// signed so the browser cannot change it. HttpOnly, SameSite=Lax, host-only, path=/.

export type PageContext = {
  checkout_id: string;
  customer_token: string | null;
  visitor_id: string | null;
  session_id: string | null;
  consent: string | null;
  return_to: string | null;
  locale: string | null;
};

const sign = (secret: string, body: string) =>
  createHmac('sha256', secret).update(body).digest('base64url');

export const cookieName = (checkoutId: string) => `hco_${checkoutId.replace(/[^A-Za-z0-9_]/g, '')}`;

export function seal(secret: string, context: PageContext): string {
  const body = Buffer.from(JSON.stringify(context)).toString('base64url');
  return `${body}.${sign(secret, body)}`;
}

export function unseal(secret: string, value: string | undefined): PageContext | null {
  if (!value) return null;
  const [body, signature] = value.split('.');
  if (!body || !signature) return null;
  const expected = Buffer.from(sign(secret, body));
  const given = Buffer.from(signature);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
  try {
    return JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as PageContext;
  } catch {
    return null;
  }
}
