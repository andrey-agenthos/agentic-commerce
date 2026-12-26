'use client';

import { m } from '../../lib/messages';
import { translator, type UiMessages } from '../../lib/translate';
import { PageLanguage } from './page-language';

/**
 * The store's API did not answer (§13): nothing is known to be wrong with the link, so the shopper
 * gets another try, of this address (its handoff fragment included) or of `again`.
 */
export function Busy({ ui, again }: { ui: UiMessages; again?: string }) {
  const t = translator(ui);
  return (
    <main className="hc-center" lang={ui.locale}>
      <PageLanguage locale={ui.locale} />
      <h1>{t.t(m.busy)}</h1>
      <p role="alert">{t.t(m.busy_text)}</p>
      <button
        className="hc-button"
        type="button"
        onClick={() => {
          if (again === undefined) window.location.reload();
          else window.location.replace(again);
        }}
      >
        {t.t(m.try_again)}
      </button>
    </main>
  );
}
