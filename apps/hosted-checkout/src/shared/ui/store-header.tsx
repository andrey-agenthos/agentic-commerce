import { m } from '../../lib/messages';
import type { translator } from '../../lib/translate';
import { BackIcon } from './icons';

/** The store's header (§8.8): its logo, or the page title without one, and the way back. */
export function StoreHeader({
  t,
  logo,
  alignment,
  cartUrl,
  storeUrl,
}: {
  t: ReturnType<typeof translator>;
  logo: { url: string; alt: string | null } | null;
  alignment: string;
  cartUrl: string | null;
  storeUrl: string | null;
}) {
  return (
    <header className="hc-header" data-alignment={alignment}>
      <div className="hc-header-row">
        {logo === null ? (
          <span className="hc-brand">{t.t(m.title)}</span>
        ) : (
          <img className="hc-logo" src={logo.url} alt={logo.alt ?? t.t(m.title)} />
        )}
        {cartUrl !== null ? (
          <a className="hc-back" href={cartUrl}>
            <BackIcon />
            <span className="hc-wide">{t.t(m.back_to_cart)}</span>
            <span className="hc-narrow">{t.t(m.cart)}</span>
          </a>
        ) : storeUrl !== null ? (
          <a className="hc-back" href={storeUrl}>
            <BackIcon />
            {t.t(m.return_to_store)}
          </a>
        ) : null}
      </div>
    </header>
  );
}
