import {
  ApiError,
  assetSignedUrl,
  assetUploadInline,
  decodePublicId,
  encodePublicId,
} from '@commerce/contracts';
import { db, eq, schema } from '@commerce/db';
import type { OperationContext, OperationHandlers } from '../gateway/handlers.js';
import { invoke } from '../gateway/invoke.js';
import type { ServerMessages } from '../i18n/server-messages.js';
import { syncAssetUsages } from '../media/usages.js';
import type { InvoiceLanguage } from './invoice-pdf.js';
import { renderInvoicePdf } from './invoice-pdf.js';
import { oin, updateInvoice, type InvoiceRow } from './invoices.js';
import { StoreSettingsNumbering } from './ports.js';

// F18 §8.16 the files of invoice documents: private F09 assets, uploaded by an app, by staff or
// drawn by the internal renderer.

type OrderRow = schema.SalesOrderRow;

const DOWNLOAD_TTL_S = 15 * 60;

/** Reads and writes a private asset on the document's behalf (`orders:*` is enough, like F17 labels). */
export function withPrivateAssets(context: OperationContext): OperationContext {
  return {
    ...context,
    principal: {
      ...context.principal,
      permissions: new Set([
        ...context.principal.permissions,
        'assets:read',
        'assets:read_private',
        'assets:write',
      ]),
    },
  };
}

/** A PDF becomes a private F09 asset. */
export async function storeInvoiceFile(
  handlers: OperationHandlers,
  context: OperationContext,
  row: InvoiceRow,
  base64: string,
): Promise<string> {
  const uploaded = await invoke(
    handlers,
    assetUploadInline,
    {
      filename: `${(row.number ?? oin(row.id)).replaceAll(/[^A-Za-z0-9._-]/g, '-')}.pdf`,
      content_base64: base64,
      declared_mime_type: 'application/pdf',
      intended_kind: 'document',
      visibility: 'private',
    },
    withPrivateAssets(context),
  );
  const id = decodePublicId('ast', uploaded.asset.id);
  if (id === undefined) throw new ApiError({ code: 'INTERNAL' });
  return id;
}

/** Keeps the file of a document from being deleted in the media library (F09 §8.9). */
export async function recordInvoiceFile(
  row: Pick<InvoiceRow, 'id'>,
  assetId: string | null,
): Promise<void> {
  await syncAssetUsages({
    entityType: 'order_invoice',
    entityId: row.id,
    field: 'asset',
    refs: assetId === null ? [] : [{ assetId }],
    isStorefrontVisible: false,
  });
}

/** The published texts closest to the order's language; English while none are published. */
async function languageOf(
  messages: ServerMessages | undefined,
  locale: string,
  timeZone: string,
): Promise<InvoiceLanguage> {
  const [base = 'en'] = locale.split('-');
  let language = 'en';
  for (const candidate of new Set([locale, base])) {
    const texts = (await messages?.namespaceMessages(candidate, 'storefront')) ?? {};
    if (Object.keys(texts).some((key) => key.startsWith('storefront.invoice.'))) {
      language = candidate;
      break;
    }
  }
  const translator = await messages?.translator({ language }, ['storefront']);
  return {
    // Serbian texts are in Latin script; without it dates and countries would be Cyrillic.
    locale: language === 'sr' ? 'sr-Latn' : language,
    timeZone,
    text: (message, params = {}) =>
      translator?.key(message.key, params, message.source) ??
      message.source.replaceAll(/\{(\w+)\}/g, (_, name: string) => String(params[name] ?? '')),
  };
}

/** Draws the PDF of a document with internal numbering and attaches it. */
export async function attachInternalPdf(
  handlers: OperationHandlers,
  messages: ServerMessages | undefined,
  row: InvoiceRow,
  order: OrderRow,
  context: OperationContext,
  now: Date,
): Promise<InvoiceRow> {
  if (row.number === null || row.content_snapshot === null) return row;
  const [corrected] =
    row.corrects_invoice_id === null
      ? []
      : await db
          .select({ number: schema.orderInvoice.number })
          .from(schema.orderInvoice)
          .where(eq(schema.orderInvoice.id, row.corrects_invoice_id))
          .limit(1);
  const { timeZone } = await new StoreSettingsNumbering().numbering();
  const pdf = await renderInvoicePdf(
    {
      kind: row.kind,
      number: row.number,
      currency: row.currency,
      issuedOn: row.issued_on,
      saleDate: row.sale_date,
      dueOn: row.due_on,
      orderNumber: order.number ?? order.draft_number,
      correctsNumber: corrected?.number ?? null,
      content: row.content_snapshot,
    },
    await languageOf(messages, order.customer_locale, timeZone),
  );
  const assetId = await storeInvoiceFile(handlers, context, row, pdf.toString('base64'));
  await recordInvoiceFile(row, assetId);
  return updateInvoice(row, { asset_id: assetId }, context, now);
}

/** Where the document can be downloaded: its private file (15 minutes) or the provider's URL. */
export async function invoiceUrl(
  handlers: OperationHandlers,
  context: OperationContext,
  row: InvoiceRow,
  now: Date,
): Promise<{ url: string; expires_at: string | null } | null> {
  if (row.asset_id === null) {
    return row.external_url === null ? null : { url: row.external_url, expires_at: null };
  }
  const signed = await invoke(
    handlers,
    assetSignedUrl,
    {
      id: encodePublicId('ast', row.asset_id),
      type: 'original',
      ttl_s: DOWNLOAD_TTL_S,
      download: true,
    },
    withPrivateAssets(context),
  );
  return {
    url: signed.url,
    expires_at: signed.expires_at ?? new Date(now.getTime() + DOWNLOAD_TTL_S * 1000).toISOString(),
  };
}
