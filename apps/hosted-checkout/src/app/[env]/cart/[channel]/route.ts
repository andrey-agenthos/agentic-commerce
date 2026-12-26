import { NextResponse, type NextRequest } from 'next/server';
import { isTemporary, storefront } from '../../../../lib/api';
import { VISITOR_COOKIE, callWith, keyCaller, visitorOf } from '../../../../lib/caller';
import { linkProblem } from '../../../../lib/link-problem';
import { CallFailed } from '../../../../lib/payment';
import {
  PERMALINK_REUSE_SECONDS,
  openPermalink,
  parseItems,
  permalinkCookie,
  permalinkKey,
} from '../../../../lib/permalink';

// F30 §8.7 cart permalink: a new checkout with the link's lines and code, then 303 to its page.
// Reopening the same link within 30 minutes returns the same checkout (BR-F30-71).

type Config = { cart_permalinks_enabled: boolean; permalink_max_lines: number };

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ env: string; channel: string }> },
): Promise<NextResponse> {
  const { env, channel } = await params;
  const caller = keyCaller(env);
  if (caller === null) return new NextResponse(null, { status: 404 });
  const config = await storefront<Config>(
    caller,
    'GET',
    `/hosted-checkout/config?channel=${encodeURIComponent(channel)}`,
  );
  if (!config.ok) return linkProblem(request, env, isTemporary(config));
  if (!config.data.cart_permalinks_enabled) return linkProblem(request, env, false);
  const query = request.nextUrl.searchParams;
  const items = parseItems(query.get('items'), config.data.permalink_max_lines);
  if (items === null) return linkProblem(request, env, false);
  const code = query.get('code')?.trim() || null;
  const key = permalinkKey(items, code);
  const page = (id: string, skipped = 0) => {
    const url = new URL(`/${env}/c/${id}`, request.nextUrl.origin);
    if (skipped > 0) url.searchParams.set('skipped', String(skipped));
    return url;
  };

  const reused = request.cookies.get(permalinkCookie(key))?.value;
  if (reused !== undefined) {
    const checkout = await storefront<{ status: string }>(
      caller,
      'GET',
      `/checkout/${encodeURIComponent(reused)}`,
    );
    if (checkout.ok && checkout.data.status === 'active') {
      return NextResponse.redirect(page(reused), 303);
    }
  }

  const visitor = visitorOf(request.cookies.get(VISITOR_COOKIE)?.value);
  let opened;
  try {
    opened = await openPermalink(callWith(caller), {
      channel,
      items,
      code,
      email: query.get('email'),
      locale: query.get('locale'),
      visitorId: visitor.id,
    });
  } catch (error) {
    return linkProblem(request, env, error instanceof CallFailed && error.temporary);
  }
  const response = NextResponse.redirect(page(opened.checkoutId, opened.skipped.length), 303);
  const secure = caller.config.secureCookies;
  response.cookies.set(permalinkCookie(key), opened.checkoutId, {
    httpOnly: true,
    secure,
    sameSite: 'lax',
    path: '/',
    maxAge: PERMALINK_REUSE_SECONDS,
  });
  if (visitor.fresh) {
    response.cookies.set(VISITOR_COOKIE, visitor.id, {
      httpOnly: true,
      secure,
      sameSite: 'lax',
      path: '/',
      maxAge: 365 * 24 * 60 * 60,
    });
  }
  return response;
}
