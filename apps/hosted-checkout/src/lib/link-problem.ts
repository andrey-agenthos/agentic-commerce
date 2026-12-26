import { NextResponse, type NextRequest } from 'next/server';

// Links that open no checkout go to `/{env}/link`, which says why; `again` is the link itself when
// another try can work.

/** To the page of a link that is not valid, or with `temporary` of one to try again. */
export function linkProblem(request: NextRequest, env: string, temporary: boolean): NextResponse {
  const url = new URL(`/${env}/link`, request.nextUrl.origin);
  if (temporary) url.searchParams.set('again', request.nextUrl.pathname + request.nextUrl.search);
  return NextResponse.redirect(url, 303);
}

/** The `again` of the query when it is a cart or recovery link of this environment, else null. */
export function retryPath(env: string, value: unknown): string | null {
  if (typeof value !== 'string') return null;
  return value.startsWith(`/${env}/r/`) || value.startsWith(`/${env}/cart/`) ? value : null;
}
