'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { m } from '../../../../lib/messages';
import { translator, type UiMessages } from '../../../../lib/translate';
import { Busy } from '../../../../shared/ui/busy';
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
  const [state, setState] = useState<'working' | 'failed' | 'sign_in' | 'busy'>('working');
  const t = translator(ui);

  useEffect(() => {
    const token = new URLSearchParams(window.location.hash.slice(1)).get('h');
    void redeem(environment, checkoutId, token).then((result) => {
      // An unanswered token stays in the address, for the next try.
      if (token !== null && result !== 'busy') {
        window.history.replaceState(null, '', window.location.pathname + window.location.search);
      }
      if (result === 'done') router.refresh();
      else if (result === 'busy') setState('busy');
      else setState(token === null && redeemed ? 'sign_in' : 'failed');
    });
  }, [environment, checkoutId, redeemed, router]);

  if (state === 'busy') return <Busy ui={ui} />;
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
  if (token === null) return 'refused';
  const response = await fetch('/api/handoff', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ environment, checkout_id: checkoutId, token }),
  }).catch(() => null);
  if (response === null || response.status >= 500 || response.status === 429) return 'busy';
  return response.ok ? 'done' : 'refused';
}
