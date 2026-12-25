'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { m } from '../../../../lib/messages';
import { translator, type UiMessages } from '../../../../lib/translate';
import { PageLanguage } from '../../../../shared/ui/page-language';

// §8.3 on the client: reads `#h=` once, posts it to the same-origin handoff route, drops the
// fragment from the address bar and reloads the page with the cookie.

export function Handoff({
  environment,
  checkoutId,
  redeemed,
  ui,
}: {
  environment: string;
  checkoutId: string;
  redeemed: boolean;
  ui: UiMessages;
}) {
  const router = useRouter();
  const [state, setState] = useState<'working' | 'failed' | 'sign_in'>('working');
  const t = translator(ui);

  useEffect(() => {
    const token = new URLSearchParams(window.location.hash.slice(1)).get('h');
    if (token !== null) {
      window.history.replaceState(null, '', window.location.pathname + window.location.search);
    }
    void redeem(environment, checkoutId, token).then((ok) => {
      if (ok) router.refresh();
      else setState(token === null && redeemed ? 'sign_in' : 'failed');
    });
  }, [environment, checkoutId, redeemed, router]);

  // The text arrives after the page did, so it is announced (WCAG 4.1.3).
  return (
    <main className="hc-center" lang={ui.locale} aria-busy={state === 'working'}>
      <PageLanguage locale={ui.locale} />
      <p role="status">
        {state === 'working' ? null : t.t(state === 'sign_in' ? m.sign_in_required : m.not_found)}
      </p>
    </main>
  );
}

/** Posts the fragment token to the same-origin handoff route; no token is no session. */
async function redeem(environment: string, checkoutId: string, token: string | null) {
  if (token === null) return false;
  const response = await fetch('/api/handoff', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ environment, checkout_id: checkoutId, token }),
  });
  return response.ok;
}
