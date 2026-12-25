import { cspViolation } from '../../../lib/csp-report';

// F30 §14: browsers post here what the page's Content-Security-Policy blocked. A script that is
// not in the inventory shows up as a `csp_violation` line in the service's log.

const MAX_BYTES = 8_192;

export async function POST(request: Request): Promise<Response> {
  const none = new Response(null, { status: 204 });
  if (Number(request.headers.get('content-length') ?? Number.NaN) <= MAX_BYTES) {
    const violation = cspViolation(await request.json().catch(() => null));
    if (violation !== null) {
      console.warn(JSON.stringify({ event: 'csp_violation', ...violation }));
    }
  }
  return none;
}
