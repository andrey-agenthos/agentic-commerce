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
  upload: {
    action: msg('upload.action', 'Add existing invoice'),
    title: msg('upload.title', 'Add existing invoice'),
    body: msg(
      'upload.body',
      'For a document issued outside this system. It is saved as issued under its own number.',
    ),
    kind: msg('upload.kind', 'Document'),
    number: msg('upload.number', 'Number'),
    issuedOn: msg('upload.issued_on', 'Issue date'),
    total: msg('upload.total', 'Total with tax'),
    source: msg('upload.source', 'Document file'),
    sourceFile: msg('upload.source_file', 'PDF file'),
    sourceLink: msg('upload.source_link', 'Web link'),
    chooseFile: msg('upload.choose_file', 'Choose file'),
    changeFile: msg('upload.change_file', 'Change file'),
    link: msg('upload.link', 'Link to the document'),
    save: msg('upload.save', 'Save'),
  },
  complete: {
    action: msg('complete.action', 'Enter manually'),
    title: msg('complete.title', 'Enter the document manually'),
    body: msg(
      'complete.body',
      'Use this when the invoice app did not finish. The document becomes issued.',
    ),
  },
  provider: {
    app: msg('provider.app', 'From the invoice app'),
    integration: msg('provider.integration', 'From the connected service'),
    manual_upload: msg('provider.manual_upload', 'Added by hand'),
    external_url: msg('provider.external_url', 'Added as a link'),
  },
  preparing: msg('preparing', 'The file is not ready yet. Try again in a few seconds.'),
  draft: {
    action: msg('draft.action', 'Send proforma'),
    title: msg('draft.title', 'Send a document to {email}'),
    body: msg(
      'draft.body',
      'It is made from the draft as it is now. Later changes of the draft do not change it.',
    ),
    submit: msg('draft.submit', 'Send'),
  },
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
