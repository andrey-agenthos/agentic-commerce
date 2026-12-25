import type { Metadata } from 'next';
import type { StorefrontOrder } from '@commerce/contracts';
import { notFound } from 'next/navigation';
import { storefront } from '../../../../lib/api';
import { apiUrlFor, keyFor, readConfig } from '../../../../lib/config';
import { m } from '../../../../lib/messages';
import { tendersOf } from '../../../../lib/summary';
import { money, translator } from '../../../../lib/translate';
import { uiMessages } from '../../../../lib/ui-messages';
import { PageLanguage } from '../../../../shared/ui/page-language';

// §8.6 hosted order page: the order by its token (F18 `order.get_by_token`); addresses stay
// masked unless F18 unmasks them (BR-F30-51). It never lists other orders.

// Every page has a title (WCAG 2.4.2).
export async function generateMetadata({
  params,
}: {
  params: Promise<{ env: string; token: string }>;
}): Promise<Metadata> {
  const { env } = await params;
  const config = readConfig();
  const key = keyFor(config, env);
  const ui =
    key === null ? null : await uiMessages({ config, apiUrl: apiUrlFor(config, env), key }, null);
  return { title: translator(ui).t(m.thank_you) };
}

export default async function OrderPage({
  params,
}: {
  params: Promise<{ env: string; token: string }>;
}) {
  const { env, token } = await params;
  const config = readConfig();
  const key = keyFor(config, env);
  if (key === null) notFound();
  const found = await storefront<StorefrontOrder>(
    { config, apiUrl: apiUrlFor(config, env), key, context: null },
    'GET',
    `/orders/by-token/${encodeURIComponent(token)}`,
  );
  const caller = { config, apiUrl: apiUrlFor(config, env), key };
  const ui = await uiMessages(caller, found.ok ? found.data.customer_locale : null);
  const t = translator(ui);
  if (!found.ok) {
    return (
      <main className="hc-center" lang={ui.locale}>
        <PageLanguage locale={ui.locale} />
        <p>{t.t(m.order_expired)}</p>
      </main>
    );
  }
  const order = found.data;
  const locale = order.customer_locale;
  const fmt = (amount: string) => money(amount, order.currency, locale);
  const tenders = tendersOf({
    gift_card_applied: order.payment.gift_card_tender,
    store_credit_applied: order.payment.store_credit_tender,
  });
  return (
    <main className="hc-center" lang={ui.locale}>
      <PageLanguage locale={ui.locale} />
      <h1>{t.t(m.thank_you)}</h1>
      <p>{t.t(m.order_number, { number: order.number ?? '' })}</p>
      <div className="hc-summary" style={{ textAlign: 'left' }}>
        {order.lines.map((line) => (
          <div className="hc-line" key={line.id}>
            <span>
              {line.product_name}
              <br />
              <span className="hc-muted">{t.t(m.quantity, { quantity: line.quantity })}</span>
            </span>
          </div>
        ))}
        <div className="hc-total">
          <span>{t.t(m.total)}</span>
          <span>{fmt(order.totals.total.gross)}</span>
        </div>
        {/* What gift cards and store credit paid, then what is left (cash on delivery, transfer). */}
        {tenders.showAmountDue ? (
          <>
            {tenders.giftCards > 0 && (
              <div className="hc-line">
                <span>{t.t(m.gift_card)}</span>
                <span>{fmt(String(-tenders.giftCards))}</span>
              </div>
            )}
            {tenders.storeCredit > 0 && (
              <div className="hc-line">
                <span>{t.t(m.store_credit_applied)}</span>
                <span>{fmt(String(-tenders.storeCredit))}</span>
              </div>
            )}
            <div className="hc-total">
              <span>{t.t(m.amount_due)}</span>
              <span>{fmt(order.payment.amount_due)}</span>
            </div>
          </>
        ) : null}
      </div>
    </main>
  );
}
