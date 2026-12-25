import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { storefront } from '../../../../lib/api';
import { callerFor, getCheckout } from '../../../../lib/page';
import { parseDeclineReason } from '../../../../lib/payment';
import { m } from '../../../../lib/messages';
import type { GiftOptions, LoyaltyQuote } from '../../../../lib/summary';
import { themeStyle, type Theme } from '../../../../lib/theme';
import { translator } from '../../../../lib/translate';
import { uiMessages } from '../../../../lib/ui-messages';
import { CheckoutForm, type DeliveryOption, type PaymentOption } from './checkout-form';
import { Handoff } from './handoff';
import { PendingPayment } from './pending-payment';
import { PageLanguage } from '../../../../shared/ui/page-language';

// F30 §8.3–§8.5: one page per checkout. Without a readable checkout the page first redeems the
// handoff fragment (client side); a customer-owned checkout without a session shows only the
// sign-in notice (BR-F30-24).

type Config = {
  channel: string;
  theme: Theme;
  notice: string | null;
  store_url: string | null;
  cart_url: string | null;
  test_mode: boolean;
};

// Every page has a title (WCAG 2.4.2); the checkout's own locale is not known before it is read.
export async function generateMetadata({
  params,
}: {
  params: Promise<{ env: string; checkoutId: string }>;
}): Promise<Metadata> {
  const { env, checkoutId } = await params;
  const caller = await callerFor(env, checkoutId);
  const ui = caller === null ? null : await uiMessages(caller, caller.context?.locale);
  return { title: translator(ui).t(m.title) };
}

export default async function CheckoutPage({
  params,
  searchParams,
}: {
  params: Promise<{ env: string; checkoutId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { env, checkoutId } = await params;
  const query = await searchParams;
  const back = query['payment'];
  const paymentNotice = back === 'failed' || back === 'pending' ? back : null;
  const declineReason = parseDeclineReason(query['reason']);
  // §8.7: items of a cart link that could not be added (AC-F30-14).
  const skipped = Math.max(0, Math.min(100, Number(query['skipped']) || 0));
  const caller = await callerFor(env, checkoutId);
  if (caller === null) notFound();
  const checkout = await getCheckout(caller, checkoutId);
  if (!checkout.ok) {
    return (
      <Handoff
        environment={env}
        checkoutId={checkoutId}
        redeemed={caller.context !== null}
        ui={await uiMessages(caller, caller.context?.locale)}
      />
    );
  }
  const c = checkout.data;
  const ui = await uiMessages(caller, caller.context?.locale ?? c.locale);
  const t = translator(ui);
  const config = await storefront<Config>(
    caller,
    'GET',
    `/hosted-checkout/config?channel=${encodeURIComponent(c.channel.id)}`,
  );
  if (!config.ok) {
    return (
      <main className="hc-center" lang={ui.locale}>
        <PageLanguage locale={ui.locale} />
        <h1>{t.t(m.unavailable)}</h1>
      </main>
    );
  }
  const theme = config.data.theme;
  const style = themeStyle(theme);
  // §8.8 logo: the store's asset through F09 `media.asset`; without one the store has its name.
  const logo = theme.logo_asset_id
    ? await storefront<{ url: string; alt: string | null }>(
        caller,
        'GET',
        `/media/asset?id=${encodeURIComponent(theme.logo_asset_id)}`,
      )
    : null;

  // F15 `checkout.delivery_options`: only available options are listed.
  const delivery = c.shipping_address
    ? await storefront<{ options: DeliveryOption[] }>(
        caller,
        'GET',
        `/checkout/${encodeURIComponent(c.id)}/delivery-options`,
      )
    : null;
  // The address form's country list: the channel's countries, its default first (F05).
  const channel = await storefront<{
    default_country: string;
    countries: { code: string; name: string }[];
  }>(caller, 'GET', `/channel/${encodeURIComponent(c.channel.id)}`);
  // F20.9 points of a signed-in shopper (`checkout.loyalty_quote`); a guest has none.
  const loyalty =
    c.customer === null
      ? null
      : await storefront<LoyaltyQuote>(
          caller,
          'GET',
          `/checkout/${encodeURIComponent(c.id)}/loyalty`,
        );
  // F15 `checkout.gift_options`: gifts to choose among and whether a gift message is offered.
  const gifts = await storefront<GiftOptions>(
    caller,
    'GET',
    `/checkout/${encodeURIComponent(c.id)}/gift-options`,
  );
  const payment = await storefront<{ items: PaymentOption[] }>(
    caller,
    'GET',
    `/payment/methods?checkout_id=${encodeURIComponent(c.id)}`,
  );

  return (
    <div className="hc-theme" style={style} lang={ui.locale}>
      <PageLanguage locale={ui.locale} />
      {config.data.test_mode ? (
        <div className="hc-banner" role="status">
          {t.t(m.test_banner)}
        </div>
      ) : null}
      <header className="hc-header">
        <h1 className="hc-brand">
          {logo?.ok ? (
            <img className="hc-logo" src={logo.data.url} alt={logo.data.alt ?? t.t(m.title)} />
          ) : (
            t.t(m.title)
          )}
        </h1>
        {config.data.cart_url ? (
          <a href={config.data.cart_url}>{t.t(m.back_to_cart)}</a>
        ) : config.data.store_url ? (
          <a href={config.data.store_url}>{t.t(m.return_to_store)}</a>
        ) : null}
      </header>
      {paymentNotice === 'pending' && c.status === 'active' ? (
        <PendingPayment
          environment={env}
          checkoutId={c.id}
          storeUrl={config.data.store_url}
          ui={ui}
        />
      ) : (
        <CheckoutForm
          environment={env}
          checkout={c}
          notice={config.data.notice}
          paymentNotice={paymentNotice}
          declineReason={declineReason}
          skipped={skipped}
          deliveryOptions={delivery?.ok ? delivery.data.options : []}
          paymentOptions={payment.ok ? payment.data.items : []}
          locale={ui.locale}
          ui={ui}
          countries={channel.ok ? channel.data.countries : []}
          defaultCountry={channel.ok ? channel.data.default_country : null}
          loyalty={loyalty?.ok ? loyalty.data : null}
          giftOptions={gifts.ok ? gifts.data : null}
        />
      )}
    </div>
  );
}
