import { defineMessage } from '../../../shared/i18n';

const msg = (key: string, source: string) =>
  defineMessage({ key: `orders.invoices.${key}`, source });

/** F18 §12.2 the Invoices card (slice F18.13, dashboard part). */
export const invoiceMessages = {
  title: msg('title', 'Invoices'),
  empty: msg('empty', 'No invoice yet.'),
  request: msg('request', 'Request invoice'),
  download: msg('download', 'Download'),
  send: msg('send', 'Send'),
  retry: msg('retry', 'Retry'),
  void: msg('void', 'Void'),
  sentTo: msg('sent_to', 'Sent to {email}'),
  sendTitle: msg('send_title', 'Send {number}'),
  email: msg('email', 'Email'),
  voidTitle: msg('void_title', 'Void {number}'),
  voidBody: msg(
    'void_body',
    'A voided document stays on the order with its number. Issue a new one if needed.',
  ),
  voidReason: msg('void_reason', 'Reason'),
  failed: msg('failed', 'The invoice could not be updated. Try again.'),
  kind: {
    invoice: msg('kind.invoice', 'Invoice'),
    credit_note: msg('kind.credit_note', 'Credit note'),
    proforma: msg('kind.proforma', 'Proforma'),
  },
  status: {
    requested: msg('status.requested', 'Requested'),
    issued: msg('status.issued', 'Issued'),
    failed: msg('status.failed', 'Failed'),
    voided: msg('status.voided', 'Voided'),
  },
};
