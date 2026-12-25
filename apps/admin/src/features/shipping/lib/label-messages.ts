import type { ShipmentLabel } from '@commerce/contracts';
import { defineMessage } from '../../../shared/i18n';
import type { StatusTone } from '../../../shared/ui';

const m = (key: string, source: string) => defineMessage({ key: `shipping.labels.${key}`, source });

/** Messages of the shipping labels on an order's fulfillment cards (F17 §12.7, slice F17.10). */
export const labelMessages = {
  heading: m('heading', 'Shipping labels'),
  buy: m('buy', 'Buy shipping label'),
  buyAnother: m('buy_another', 'Buy another label'),
  dialogTitle: m('dialog.title', 'Buy shipping label'),
  dialogBody: m(
    'dialog.body',
    'Pick a carrier service. The label is charged by the carrier and its tracking number is added to the fulfillment.',
  ),
  quoting: m('quoting', 'Getting rates…'),
  noQuotes: m('no_quotes', 'No carrier account with labels can quote this fulfillment.'),
  quoteFailed: m('quote_failed', '{name}: rates unavailable'),
  summary: m(
    'summary',
    '{count, plural, one {# parcel} other {# parcels}} · Customer paid {amount} for shipping',
  ),
  transit: m('transit', ' · {min}–{max} days'),
  service: m('service', '{account} · {service}'),
  markShipped: m('mark_shipped', 'Mark the fulfillment as shipped'),
  purchase: m('purchase', 'Buy label for {amount}'),
  purchaseNoQuote: m('purchase_no_quote', 'Buy label'),
  failed: m('failed', 'The label could not be bought. Try again.'),
  download: m('download', 'Print label'),
  void: m('void', 'Void label'),
  voidTitle: m('void.title', 'Void this label?'),
  voidBody: m(
    'void.body',
    'The carrier cancels the label and refunds it per its terms. The tracking number is removed from the fulfillment. This cannot be undone.',
  ),
  tracking: m('tracking', 'Tracking {number}'),
  cost: m('cost', 'Cost {amount}'),
  error: m('error', 'Carrier said: {message}'),
  statuses: {
    pending: m('status.pending', 'Buying'),
    purchased: m('status.purchased', 'Purchased'),
    failed: m('status.failed', 'Failed'),
    void_requested: m('status.void_requested', 'Voiding'),
    voided: m('status.voided', 'Voided'),
    void_failed: m('status.void_failed', 'Void failed'),
  },
};

export const LABEL_TONES: Record<ShipmentLabel['status'], StatusTone> = {
  pending: 'info',
  purchased: 'ok',
  void_requested: 'info',
  failed: 'bad',
  voided: 'neutral',
  void_failed: 'warn',
};
