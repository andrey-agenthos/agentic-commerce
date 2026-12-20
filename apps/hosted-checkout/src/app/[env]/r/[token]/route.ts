import { NextResponse, type NextRequest } from 'next/server';
import { storefront } from '../../../../lib/api';
import { keyCaller } from '../../../../lib/caller';

// F30 §8.10 recovery link: F15 `checkout.recover` restores the cart, then 303 to its page. An
// invalid or expired token, or a checkout that needs the shopper to sign in first, is a 404 (MVP).

type Recovered = { checkout: { id: string; channel: { id: string } } | null };

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ env: string; token: string }> },
): Promise<NextResponse> {
  const { env, token } = await params;
  const caller = keyCaller(env);
  if (caller === null) return new NextResponse(null, { status: 404 });
  const recovered = await storefront<Recovered>(caller, 'POST', '/checkout/recover', { token });
  if (recovered.ok && recovered.data.checkout !== null) {
    const url = new URL(`/${env}/c/${recovered.data.checkout.id}`, request.nextUrl.origin);
    return NextResponse.redirect(url, 303);
  }
  return new NextResponse(null, { status: 404 });
}
