import { NextResponse, type NextRequest } from 'next/server';
import { isTemporary, storefront } from '../../../../lib/api';
import { keyCaller } from '../../../../lib/caller';
import { linkProblem } from '../../../../lib/link-problem';

// F30 §8.10 recovery link: F15 `checkout.recover` restores the cart, then 303 to its page. An
// invalid or expired token, or a checkout that needs the shopper to sign in first, ends on the page
// that says the link is not valid (MVP).

type Recovered = { checkout: { id: string; channel: { id: string } } | null };

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ env: string; token: string }> },
): Promise<NextResponse> {
  const { env, token } = await params;
  const caller = keyCaller(env);
  if (caller === null) return new NextResponse(null, { status: 404 });
  // A discount email adds `?voucher=` to the link (BR-F19-170): the code goes on without typing.
  const voucher = request.nextUrl.searchParams.get('voucher')?.trim() ?? '';
  const recovered = await storefront<Recovered>(caller, 'POST', '/checkout/recover', {
    token,
    // Anything that cannot be a code is left out, so a mangled link still opens the cart.
    ...(voucher !== '' && voucher.length <= 64 ? { voucher_code: voucher } : {}),
  });
  if (recovered.ok && recovered.data.checkout !== null) {
    const url = new URL(`/${env}/c/${recovered.data.checkout.id}`, request.nextUrl.origin);
    return NextResponse.redirect(url, 303);
  }
  return linkProblem(request, env, isTemporary(recovered));
}
