// F27.7 draft-mode route helper for the Next.js App Router. The client's `preview_url_template`
// points at this route (`https://shop.example/api/draft?path={path}&token={token}`): it turns on
// Next.js draft mode, keeps the preview token in an http-only cookie and redirects to the page,
// which then reads its layout with `previewToken` (BR-F27-33). `next/headers` is passed in, so
// the SDK does not depend on a Next.js version.

export const PREVIEW_COOKIE = 'commerce_layout_preview';

type DraftMode = { enable(): void; disable(): void; isEnabled: boolean };
type CookieReader = { get(name: string): { value: string } | undefined };

export type DraftModeRouteOptions = {
  /** `draftMode` from `next/headers`. */
  draftMode: () => Promise<DraftMode>;
  /** Cookie name of the token; default `commerce_layout_preview`. */
  cookieName?: string;
};

/** Only same-site absolute paths: never an open redirect. */
function safePath(path: string | null): string {
  if (path === null || !path.startsWith('/') || path.startsWith('//') || path.includes('\\')) {
    return '/';
  }
  return path;
}

/** `export const GET = createDraftModeRoute({ draftMode })` in `app/api/draft/route.ts`. */
export function createDraftModeRoute(options: DraftModeRouteOptions) {
  const name = options.cookieName ?? PREVIEW_COOKIE;
  return async function GET(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const mode = await options.draftMode();
    const location = safePath(url.searchParams.get('path'));
    if (url.searchParams.has('disable')) {
      mode.disable();
      return new Response(null, {
        status: 307,
        headers: {
          location,
          'set-cookie': `${name}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=None`,
        },
      });
    }
    const token = url.searchParams.get('token');
    if (token === null || token === '' || token.length > 1024) {
      return new Response(null, { status: 400 });
    }
    // The API verifies the token on every read; this only carries it to the page.
    mode.enable();
    return new Response(null, {
      status: 307,
      headers: {
        location,
        'set-cookie': `${name}=${encodeURIComponent(token)}; Path=/; HttpOnly; Secure; SameSite=None`,
      },
    });
  };
}

/** The preview token of a draft-mode request, from `cookies()` of `next/headers`. */
export function previewTokenOf(
  cookies: CookieReader,
  isDraftMode: boolean,
  cookieName: string = PREVIEW_COOKIE,
): string | undefined {
  if (!isDraftMode) return undefined;
  const value = cookies.get(cookieName)?.value;
  return value === undefined || value === '' ? undefined : decodeURIComponent(value);
}
