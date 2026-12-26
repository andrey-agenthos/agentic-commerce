import type { Metadata } from 'next';
import type { StorefrontOrder } from '@commerce/contracts';
import { notFound } from 'next/navigation';
import { isTemporary, storefront } from '../../../../lib/api';
import { apiUrlFor, keyFor, readConfig } from '../../../../lib/config';
import { lineImages } from '../../../../lib/images';
import { m } from '../../../../lib/messages';
import { tendersOf } from '../../../../lib/summary';
import { themeStyle, type Theme } from '../../../../lib/theme';
import { money, translator } from '../../../../lib/translate';
import { uiMessages } from '../../../../lib/ui-messages';
import { CheckIcon } from '../../../../shared/ui/icons';
import { Busy } from '../../../../shared/ui/busy';
import { PageLanguage } from '../../../../shared/ui/page-language';
import { StoreHeader } from '../../../../shared/ui/store-header';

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
  const caller = { config, apiUrl: apiUrlFor(config, env), key, context: null };
  const ui = await uiMessages(caller, found.ok ? found.data.customer_locale : null);
  const t = translator(ui);
  if (isTemporary(found)) return <Busy ui={ui} />;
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
  const [settings, images] = await Promise.all([
    storefront<{ theme: Theme; store_url: string | null }>(
      caller,
      'GET',
      `/hosted-checkout/config?channel=${encodeURIComponent(order.channel_id)}`,
    ),
    lineImages(
      caller,
      order.lines.map((line) => line.thumbnail_asset_id),
    ),
  ]);
  // Switched off meanwhile, the page still shows the order, in the neutral colors.
  const theme = settings.ok ? settings.data.theme : null;
  const storeUrl = settings.ok ? settings.data.store_url : null;
  const logo = theme?.logo_asset_id
    ? await storefront<{ url: string; alt: string | null }>(
        caller,
        'GET',
        `/media/asset?id=${encodeURIComponent(theme.logo_asset_id)}`,
      )
    : null;
  const address = order.shipping_address;
  const subtotal =
    Number(order.totals.subtotal.gross) +
    order.discounts.reduce((sum, discount) => sum + Number(discount.amount), 0);
  const details: { label: string; lines: string[] }[] = [];
  if (address !== null) {
    // Masked without the buyer's email (BR-F30-51): the city only.
    const street = order.full_details ? address.street_address_1 : null;
    const city = [address.postal_code, address.city].filter(Boolean).join(' ');
    details.push({
      label: t.t(m.delivery),
      lines: [
        [address.first_name, address.last_name].filter(Boolean).join(' '),
        [street, city].filter(Boolean).join(', '),
      ],
    });
  }
  if (order.delivery.method_name !== null) {
    details.push({ label: t.t(m.delivery_methods), lines: [order.delivery.method_name] });
  }
  if (order.payment.payment_method_summary !== null) {
    details.push({ label: t.t(m.payment), lines: [order.payment.payment_method_summary] });
  }
  return (
    <div className="hc-theme" style={theme ? themeStyle(theme) : undefined} lang={ui.locale}>
      <PageLanguage locale={ui.locale} />
      <StoreHeader
        t={t}
        logo={logo?.ok ? logo.data : null}
        alignment={theme?.header_alignment ?? 'left'}
        cartUrl={null}
        storeUrl={null}
      />
      <main className="hc-order">
        <div className="hc-thanks">
          <span className="hc-thanks-check">
            <CheckIcon />
          </span>
          <h1>{t.t(m.thank_you)}</h1>
          <p>
            {t.t(m.order_number, { number: order.number ?? '' })}
            {order.customer_email === null ? null : (
              <>
                <br />
                {t.t(m.confirmation_sent, { email: order.customer_email })}
              </>
            )}
          </p>
        </div>
        <section className="hc-step" aria-label={t.t(m.summary)}>
          {order.lines.map((line) => {
            const url = images[line.thumbnail_asset_id ?? ''];
            return (
              <div
                className="hc-item"
                key={line.id}
                data-part={line.bundle_parent_line_id !== null}
              >
                {url === undefined ? (
                  <span className="hc-item-image" />
                ) : (
                  <img className="hc-item-image" src={url} alt="" />
                )}
                <div className="hc-item-text">
                  <span className="hc-item-name">{line.product_name}</span>
                  <span className="hc-muted">
                    {[
                      line.variant_name === line.product_name ? null : line.variant_name,
                      t.t(m.quantity, { quantity: line.quantity }),
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </span>
                </div>
                <span className="hc-item-price">
                  {fmt(String(Number(line.total_price) + Number(line.order_discount_allocated)))}
                </span>
              </div>
            );
          })}
          <div className="hc-sums">
            <div className="hc-line">
              <span>{t.t(m.subtotal)}</span>
              <span>{fmt(String(subtotal))}</span>
            </div>
            {order.delivery.method_name === null ? null : (
              <div className="hc-line">
                <span>{t.t(m.shipping)}</span>
                <span>
                  {Number(order.totals.shipping.gross) === 0
                    ? t.t(m.free)
                    : fmt(order.totals.shipping.gross)}
                </span>
              </div>
            )}
            {order.discounts.map((discount) => (
              <div className="hc-line" key={`${discount.source}:${discount.name}`}>
                <span>{discount.name === '' ? t.t(m.discount) : discount.name}</span>
                <span>{fmt(String(-Number(discount.amount)))}</span>
              </div>
            ))}
            <div className="hc-total" data-minor={tenders.showAmountDue}>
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
        </section>
        {details.length === 0 ? null : (
          <dl className="hc-step hc-details">
            {details.map(({ label, lines }) => (
              <div key={label}>
                <dt>{label}</dt>
                {lines.map((text) => (
                  <dd key={text}>{text}</dd>
                ))}
              </div>
            ))}
          </dl>
        )}
        {storeUrl === null ? null : (
          <a className="hc-button hc-pay" href={storeUrl}>
            {t.t(m.return_to_store)}
          </a>
        )}
      </main>
    </div>
  );
}
