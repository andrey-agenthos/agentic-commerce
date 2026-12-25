// F30 §14, AC-F30-19: opens the built pages as production serves them and checks every script
// they load: it is in the inventory (PCI DSS 6.4.3), carries the nonce of the response's
// Content-Security-Policy, and all of them together stay inside the JavaScript budget.
// Run after `next build`.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { setTimeout as wait } from 'node:timers/promises';
import { gzipSync } from 'node:zlib';
import { inventoryEntry } from '../src/lib/script-inventory.ts';

/** Gzipped JavaScript of one page. React and the Next.js runtime are 133 KB of it. */
const BUDGET_KB = 165;

const PAGES = { checkout: '/env_check/c/chk_check', order: '/env_check/o/token' };

async function listen(server: Server): Promise<number> {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return (server.address() as AddressInfo).port;
}

async function freePort(): Promise<number> {
  const server = createServer();
  const port = await listen(server);
  server.close();
  return port;
}

/** What is wrong with the scripts of one page. */
async function problemsOf(origin: string, name: string, path: string): Promise<string[]> {
  const response = await fetch(origin + path);
  if (response.status !== 200) return [`${name}: the page answers ${String(response.status)}`];
  const nonce = /'nonce-([^']+)'/.exec(response.headers.get('content-security-policy') ?? '')?.[1];
  if (nonce === undefined) return [`${name}: no nonce in the Content-Security-Policy`];

  const problems: string[] = [];
  const tags = [...(await response.text()).matchAll(/<script\b([^>]*)>/g)].map((tag) => tag[1]);
  let bytes = 0;
  for (const attributes of tags) {
    const src = /\bsrc="([^"]*)"/.exec(attributes ?? '')?.[1] ?? null;
    const label = `${name}: script ${src ?? '(inline)'}`;
    if (inventoryEntry(src) === null) problems.push(`${label} is not in the inventory`);
    if (!(attributes ?? '').includes(`nonce="${nonce}"`)) problems.push(`${label} has no nonce`);
    // Old browsers only; the ones the budget is about never download it.
    if (src === null || !src.startsWith('/') || /\bnomodule\b/i.test(attributes ?? '')) continue;
    bytes += gzipSync(await (await fetch(origin + src)).bytes(), { level: 9 }).length;
  }
  const size = Math.round(bytes / 1024);
  console.log(`${name}: ${String(tags.length)} scripts, ${String(size)} KB of JavaScript (gzip)`);
  if (bytes === 0) problems.push(`${name}: no script found, the check is broken`);
  if (size > BUDGET_KB) problems.push(`${name}: more than ${String(BUDGET_KB)} KB of JavaScript`);
  return problems;
}

// The pages load the same scripts with or without a readable checkout, so the API knows none.
const api = createServer((_request, response) => {
  response.writeHead(404, { 'content-type': 'application/json' });
  response.end(JSON.stringify({ errors: [{ code: 'NOT_FOUND', message: 'Not found' }] }));
});
const apiPort = await listen(api);
const origin = `http://127.0.0.1:${String(await freePort())}`;
const next = new URL('../node_modules/next/dist/bin/next', import.meta.url).pathname;
const app = spawn(process.execPath, [next, 'start', '--port', new URL(origin).port], {
  cwd: new URL('..', import.meta.url).pathname,
  stdio: ['ignore', 'ignore', 'inherit'],
  env: {
    ...process.env,
    NODE_ENV: 'production',
    COMMERCE_API_URL: `http://127.0.0.1:${String(apiPort)}`,
    HOSTED_CHECKOUT_API_URLS: '{}',
    HOSTED_CHECKOUT_KEYS: JSON.stringify({ env_check: 'pk_check' }),
    HOSTED_CHECKOUT_COOKIE_SECRET: 'only-for-the-check-of-the-built-pages',
  },
});

const problems: string[] = [];
try {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (
      await fetch(`${origin}/healthz`).then(
        (r) => r.ok,
        () => false,
      )
    )
      break;
    await wait(200);
  }
  for (const [name, path] of Object.entries(PAGES)) {
    problems.push(...(await problemsOf(origin, name, path)));
  }
} finally {
  app.kill();
  api.close();
}
for (const problem of problems) console.error(problem);
process.exitCode = problems.length > 0 ? 1 : 0;
