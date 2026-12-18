// Liveness probe of the hosted checkout service (deployments, e2e web servers).
export function GET(): Response {
  return new Response('ok', { headers: { 'cache-control': 'no-store' } });
}
