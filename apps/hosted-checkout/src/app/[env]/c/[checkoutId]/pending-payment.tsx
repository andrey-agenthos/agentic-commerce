'use client';

import { useEffect, useState } from 'react';
import { m } from '../../../../lib/messages';
import { translator, type UiMessages } from '../../../../lib/translate';
import { checkPendingPayment } from './actions';

// §8.5 pending: the waiting view in place of the form, so a payment that is not final yet cannot
// be paid a second time. It looks at the checkout every 3 s; after 60 s it asks once whether the
// payment failed meanwhile and otherwise becomes the PendingNotice, which keeps looking every 15 s.

const FAST_MS = 3_000;
const WAIT_MS = 60_000;
const SLOW_MS = 15_000;

export function PendingPayment({
  environment,
  checkoutId,
  storeUrl,
  ui,
}: {
  environment: string;
  checkoutId: string;
  storeUrl: string | null;
  ui: UiMessages;
}) {
  const t = translator(ui);
  const [notice, setNotice] = useState(false);

  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const started = Date.now();
    let finalAsked = false;

    const look = async () => {
      const elapsed = Date.now() - started;
      const final = !finalAsked && elapsed >= WAIT_MS;
      if (final) finalAsked = true;
      const result = await checkPendingPayment(environment, checkoutId, final).catch(() => ({
        state: 'waiting' as const,
      }));
      if (stopped) return;
      if (result.state === 'done') {
        window.location.assign(result.next);
        return;
      }
      if (result.state === 'failed') {
        const url = new URL(window.location.href);
        url.searchParams.set('payment', 'failed');
        url.searchParams.delete('reason');
        window.location.replace(url.toString());
        return;
      }
      if (finalAsked) setNotice(true);
      timer = setTimeout(() => void look(), finalAsked ? SLOW_MS : FAST_MS);
    };
    timer = setTimeout(() => void look(), FAST_MS);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [environment, checkoutId]);

  return (
    <main className="hc-center" data-testid="payment-pending">
      <h2>{t.t(m.payment_confirming)}</h2>
      <p role="status" aria-busy={!notice}>
        {t.t(notice ? m.payment_pending : m.payment_confirming_text)}
      </p>
      {notice && storeUrl !== null ? <a href={storeUrl}>{t.t(m.return_to_store)}</a> : null}
    </main>
  );
}
