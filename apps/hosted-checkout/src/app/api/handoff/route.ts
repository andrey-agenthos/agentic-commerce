import { NextResponse, type NextRequest } from 'next/server';
import { storefront } from '../../../lib/api';
import { apiUrlFor, keyFor, readConfig } from '../../../lib/config';
import { cookieName, seal, type PageContext } from '../../../lib/session';

// §8.3: the page posts the fragment token here (same origin); the token is redeemed with the
// managed key and the context goes into the page cookie, never into the address bar or logs.

type Redeemed = {
  checkout_id: string;
  customer_token: string | null;
  context: Omit<PageContext, 'checkout_id' | 'customer_token'>;
};

export async function POST(request: NextRequest): Promise<NextResponse> {
  const config = readConfig();
  const body = (await request.json().catch(() => ({}))) as {
    environment?: string;
    checkout_id?: string;
    token?: string;
  };
  const key = keyFor(config, body.environment ?? '');
  if (key === null || !body.checkout_id || !body.token) {
    return NextResponse.json({ errors: [{ code: 'NOT_FOUND' }] }, { status: 404 });
  }
  const redeemed = await storefront<Redeemed>(
    { config, apiUrl: apiUrlFor(config, body.environment ?? ''), key, context: null },
    'POST',
    '/hosted-checkout/handoff',
    { token: body.token },
  );
  if (!redeemed.ok) {
    return NextResponse.json({ errors: redeemed.errors }, { status: redeemed.status });
  }
  if (redeemed.data.checkout_id !== body.checkout_id) {
    return NextResponse.json({ errors: [{ code: 'INVALID_TOKEN' }] }, { status: 400 });
  }
  const context: PageContext = {
    checkout_id: redeemed.data.checkout_id,
    customer_token: redeemed.data.customer_token,
    ...redeemed.data.context,
  };
  const response = NextResponse.json({ ok: true });
  response.cookies.set(cookieName(context.checkout_id), seal(config.cookieSecret, context), {
    httpOnly: true,
    secure: config.secureCookies,
    sameSite: 'lax',
    path: '/',
    maxAge: 2 * 60 * 60,
  });
  return response;
}
