'use client';

import { useState, useTransition } from 'react';
import { m } from '../../../../lib/messages';
import { translator, type UiMessages } from '../../../../lib/translate';
import { openOrder } from './actions';

// §13: a checkout that became an order or expired takes no more input. The order opens only in the
// browser that paid it (`canOpen`); anyone else goes back to the store.

export function Finished({
  environment,
  checkoutId,
  expired,
  canOpen,
  storeUrl,
  ui,
}: {
  environment: string;
  checkoutId: string;
  expired: boolean;
  canOpen: boolean;
  storeUrl: string | null;
  ui: UiMessages;
}) {
  const t = translator(ui);
  const [pending, start] = useTransition();
  const [failed, setFailed] = useState(false);
  const open = () => {
    start(async () => {
      const result = await openOrder(environment, checkoutId).catch(() => null);
      if (result?.ok === true && result.next !== undefined) window.location.assign(result.next);
      else setFailed(true);
    });
  };
  return (
    <main className="hc-center">
      <h2>{t.t(expired ? m.expired : m.order_placed)}</h2>
      {failed ? (
        <p className="hc-error" role="alert">
          {t.t(m.error_generic)}
        </p>
      ) : null}
      {canOpen ? (
        <button className="hc-button" type="button" disabled={pending} onClick={open}>
          {t.t(m.view_order)}
        </button>
      ) : null}
      {storeUrl === null ? null : (
        <p>
          <a href={storeUrl}>{t.t(m.return_to_store)}</a>
        </p>
      )}
    </main>
  );
}
