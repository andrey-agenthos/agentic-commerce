import { createRequire } from 'node:module';
import type { schema } from '@commerce/db';
import type { MessageDescriptor } from '@commerce/messages';
import { formatDate, formatMoney, formatNumber } from '@commerce/messages/runtime';
import PDFDocument from 'pdfkit';
import { INVOICE_TEXTS as m } from './invoice-messages.js';

// F18 §8.16 the internal renderer: an A4 PDF from the stored content of a document (BR-F18-70), in
// the order's language. `invoiceSheet` decides what the page says, `renderInvoicePdf` draws it.

const fonts = createRequire(import.meta.url);
const REGULAR = fonts.resolve('@expo-google-fonts/noto-sans/400Regular/NotoSans_400Regular.ttf');
const BOLD = fonts.resolve('@expo-google-fonts/noto-sans/700Bold/NotoSans_700Bold.ttf');

export type InvoiceDocument = {
  kind: schema.OrderInvoiceRow['kind'];
  number: string;
  currency: string;
  issuedOn: string | null;
  saleDate: string | null;
  dueOn: string | null;
  orderNumber: string | null;
  /** Credit notes: the number of the invoice they correct. */
  correctsNumber: string | null;
  content: schema.InvoiceContent;
};

export type InvoiceLanguage = {
  /** BCP 47 locale of numbers, dates and country names. */
  locale: string;
  timeZone: string;
  text: (message: MessageDescriptor, params?: Record<string, string | number>) => string;
};

type Row = { name: string; sku: string | null; cells: string[] };

/** Everything the document says, in reading order. */
export type InvoiceSheet = {
  title: string;
  subtitle: string | null;
  facts: { label: string; value: string }[];
  parties: { heading: string; lines: string[] }[];
  columns: string[];
  rows: Row[];
  /** Tax summary per rate: rate, net, tax, gross. */
  taxes: string[][];
  totals: { label: string; value: string }[];
  notes: string[];
};

const text = (value: unknown): string | null =>
  typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
const joined = (...values: unknown[]): string | null =>
  text(
    values
      .map(text)
      .filter((value) => value !== null)
      .join(' '),
  );
const isZero = (amount: string) => Number(amount) === 0;

function addressLines(address: Record<string, unknown>, locale: string): (string | null)[] {
  const code = text(address['country']);
  let country = code;
  try {
    country = code && (new Intl.DisplayNames([locale], { type: 'region' }).of(code) ?? code);
  } catch {
    // Not a region code: shown as it is.
  }
  return [
    text(address['street_address_1']),
    text(address['street_address_2']),
    joined(address['postal_code'], address['city']),
    country,
  ];
}

function sellerLines(
  seller: Record<string, unknown>,
  { locale, text: t }: InvoiceLanguage,
): string[] {
  const vat = text(seller['vat_id']);
  const registration = text(seller['company_registration_number']);
  const identifiers = Array.isArray(seller['company_identifiers'])
    ? (seller['company_identifiers'] as { type: string; value: string }[])
    : [];
  const legalName = joined(seller['legal_name'], seller['legal_form']);
  return [
    legalName ?? text(seller['name']),
    ...addressLines((seller['address'] ?? {}) as Record<string, unknown>, locale),
    registration && t(m.registration, { value: registration }),
    vat && t(m.vatId, { value: vat }),
    ...identifiers.map(({ type, value }) =>
      type === 'other' ? value : `${type.replaceAll('_', ' ').toUpperCase()}: ${value}`,
    ),
    text(seller['registration_authority']),
    text(seller['email']),
    text(seller['phone']),
  ].filter((line): line is string => line !== null);
}

function buyerLines(
  buyer: Record<string, unknown>,
  { locale, text: t }: InvoiceLanguage,
): string[] {
  const vat = text(buyer['vat_id']);
  return [
    text(buyer['company_name']),
    joined(buyer['first_name'], buyer['last_name']),
    ...addressLines(buyer, locale),
    vat && t(m.vatId, { value: vat }),
    text(buyer['email']),
    text(buyer['phone']),
  ].filter((line): line is string => line !== null);
}

export function invoiceSheet(document: InvoiceDocument, language: InvoiceLanguage): InvoiceSheet {
  const { content, currency } = document;
  const { locale, timeZone, text: t } = language;
  const decimals = content.totals.gross.split('.')[1]?.length ?? 0;
  const amount = (value: string) =>
    formatNumber(
      value,
      { locale },
      { minimumFractionDigits: decimals, maximumFractionDigits: decimals },
    );
  const money = (value: string) => formatMoney(value, currency, { locale });
  const rate = (value: string) => formatNumber(value, { locale }, { maximumFractionDigits: 2 });
  // Stored days are calendar dates of the store: never moved by a time zone.
  const day = (value: string) => formatDate(`${value}T00:00:00Z`, { locale, timeZone: 'UTC' });
  const { paid_at: paidAt, method } = content.payment;

  const facts = [
    document.orderNumber && { label: t(m.order), value: document.orderNumber },
    document.issuedOn && { label: t(m.issuedOn), value: day(document.issuedOn) },
    document.kind !== 'proforma' &&
      document.saleDate && { label: t(m.saleDate), value: day(document.saleDate) },
    document.dueOn && !paidAt && { label: t(m.dueOn), value: day(document.dueOn) },
    method && { label: t(m.paymentMethod), value: method },
    paidAt && { label: t(m.paidOn), value: formatDate(paidAt, { locale, timeZone }) },
  ].filter((fact): fact is { label: string; value: string } => Boolean(fact));

  const rows: Row[] = content.lines.map((line) => ({
    name: line.name,
    sku: line.sku,
    cells: [
      formatNumber(line.quantity, { locale }),
      amount(line.unit_net),
      rate(line.tax_rate),
      amount(line.net),
      amount(line.tax),
      amount(line.gross),
    ],
  }));
  if (content.shipping) {
    const { name, net, tax, gross, tax_rate } = content.shipping;
    rows.push({
      name: name === '' ? t(m.shipping) : name,
      sku: null,
      cells: ['', '', rate(tax_rate), amount(net), amount(tax), amount(gross)],
    });
  }
  if (!isZero(content.adjustment_amount)) {
    rows.push({
      name: t(m.adjustment),
      sku: null,
      cells: ['', '', '', '', '', amount(content.adjustment_amount)],
    });
  }

  return {
    title: t(m[document.kind], { number: document.number }),
    subtitle:
      document.correctsNumber === null ? null : t(m.corrects, { number: document.correctsNumber }),
    facts,
    parties: [
      { heading: t(m.seller), lines: sellerLines(content.seller, language) },
      { heading: t(m.buyer), lines: buyerLines(content.buyer, language) },
    ],
    columns: [m.item, m.quantity, m.unitNet, m.rate, m.net, m.tax, m.gross].map((c) => t(c)),
    rows,
    taxes: content.tax_summary.map((entry) => [
      rate(entry.tax_rate),
      amount(entry.net),
      amount(entry.tax),
      amount(entry.gross),
    ]),
    totals: [
      { label: t(m.net), value: money(content.totals.net) },
      { label: t(m.tax), value: money(content.totals.tax) },
      { label: t(m.total), value: money(content.totals.gross) },
    ],
    notes: [
      isZero(content.discount_amount)
        ? null
        : t(m.discount, { amount: money(content.discount_amount) }),
      content.notes,
      document.kind === 'proforma' ? t(m.proformaNote) : null,
    ].filter((note): note is string => note !== null),
  };
}

// ---------------------------------------------------------------------------------------------
// Drawing

const MARGIN = 45;
const INK = '#1a1a1a';
const MUTED = '#666666';
const RULE = '#d0d0d0';
/** Widths of the numeric columns; the item column takes the rest. */
const NUMERIC = [34, 62, 40, 62, 56, 66];
const GAP = 6;

export function renderInvoicePdf(
  document: InvoiceDocument,
  language: InvoiceLanguage,
): Promise<Buffer> {
  const sheet = invoiceSheet(document, language);
  const pdf = new PDFDocument({
    size: 'A4',
    margin: MARGIN,
    bufferPages: true,
    font: REGULAR,
    lang: language.locale,
    info: { Title: sheet.title },
  });
  const chunks: Buffer[] = [];
  const done = new Promise<Buffer>((resolve, reject) => {
    pdf.on('data', (chunk: Buffer) => chunks.push(chunk));
    pdf.on('end', () => {
      resolve(Buffer.concat(chunks));
    });
    pdf.on('error', reject);
  });
  pdf.registerFont('regular', REGULAR).registerFont('bold', BOLD);

  const left = MARGIN;
  const width = pdf.page.width - 2 * MARGIN;
  const bottom = pdf.page.height - MARGIN - 20;
  const itemWidth = width - NUMERIC.reduce((sum, w) => sum + w, 0);
  const style = (font: 'regular' | 'bold', size: number, color = INK) =>
    pdf.font(font).fontSize(size).fillColor(color);
  const rule = (y: number) =>
    pdf
      .moveTo(left, y)
      .lineTo(left + width, y)
      .lineWidth(0.5)
      .strokeColor(RULE)
      .stroke();
  const ensure = (height: number, y: number): number => {
    if (y + height <= bottom) return y;
    pdf.addPage();
    return MARGIN;
  };
  /** Draws lines of text under each other and answers where they end. */
  const block = (lines: string[], x: number, y: number, blockWidth: number): number => {
    let at = y;
    for (const line of lines) {
      pdf.text(line, x, at, { width: blockWidth });
      at = pdf.y + 1;
    }
    return at;
  };

  // Title and facts.
  style('bold', 18).text(sheet.title, left, MARGIN, { width });
  if (sheet.subtitle !== null) style('regular', 10, MUTED).text(sheet.subtitle, { width });
  let y = pdf.y + 10;
  for (const fact of sheet.facts) {
    style('regular', 9, MUTED).text(fact.label, left, y, { width: 130 });
    const end = pdf.y;
    style('regular', 9).text(fact.value, left + 135, y, { width: width - 135 });
    y = Math.max(end, pdf.y) + 1;
  }

  // Seller and buyer side by side.
  y += 14;
  const half = (width - 20) / 2;
  const ends = sheet.parties.map((party, index) => {
    const x = left + index * (half + 20);
    style('bold', 9, MUTED).text(party.heading, x, y, { width: half });
    const start = pdf.y + 2;
    style('regular', 9.5);
    return block(party.lines, x, start, half);
  });
  y = Math.max(...ends) + 18;

  // Lines.
  const numeric = (cells: string[], at: number) => {
    let x = left + itemWidth;
    cells.forEach((cell, index) => {
      const cellWidth = NUMERIC[index] ?? 0;
      if (cell !== '') {
        pdf.text(cell, x + GAP, at, { width: cellWidth - GAP, align: 'right', lineBreak: false });
      }
      x += cellWidth;
    });
  };
  const header = (at: number): number => {
    style('bold', 8, MUTED);
    pdf.text(sheet.columns[0] ?? '', left, at, { width: itemWidth - GAP });
    numeric(sheet.columns.slice(1), at);
    rule(at + 14);
    return at + 19;
  };
  y = header(ensure(60, y));
  for (const row of sheet.rows) {
    style('regular', 9);
    const nameHeight = pdf.heightOfString(row.name, { width: itemWidth - GAP });
    const height = nameHeight + (row.sku === null ? 0 : 11);
    if (y + height > bottom) {
      pdf.addPage();
      y = header(MARGIN);
      style('regular', 9);
    }
    pdf.text(row.name, left, y, { width: itemWidth - GAP });
    numeric(row.cells, y);
    if (row.sku !== null) {
      style('regular', 7.5, MUTED).text(row.sku, left, y + nameHeight, { width: itemWidth - GAP });
    }
    y += height + 5;
  }
  rule(y);

  // Tax per rate under the matching columns, then the totals.
  y = ensure(sheet.taxes.length * 13 + 70, y + 7);
  style('regular', 8, MUTED);
  for (const [rate = '', net = '', tax = '', gross = ''] of sheet.taxes) {
    numeric(['', '', rate, net, tax, gross], y);
    y += 13;
  }
  y += 8;
  sheet.totals.forEach((total, index) => {
    const isLast = index === sheet.totals.length - 1;
    style(isLast ? 'bold' : 'regular', isLast ? 12 : 9.5);
    pdf.text(total.label, left + width - 260, y, { width: 120, align: 'right' });
    pdf.text(total.value, left + width - 135, y, { width: 135, align: 'right' });
    y = pdf.y + 3;
  });

  y += 14;
  for (const note of sheet.notes) {
    style('regular', 8.5, MUTED);
    y = ensure(pdf.heightOfString(note, { width }), y);
    pdf.text(note, left, y, { width });
    y = pdf.y + 4;
  }

  const { count } = pdf.bufferedPageRange();
  for (let page = 0; page < count; page += 1) {
    pdf.switchToPage(page);
    // Below the bottom margin, where text would otherwise open a new page.
    pdf.page.margins.bottom = 0;
    style('regular', 7.5, MUTED).text(
      language.text(m.page, { page: page + 1, pages: count }),
      left,
      pdf.page.height - MARGIN + 8,
      { width, align: 'center', lineBreak: false },
    );
  }
  pdf.end();
  return done;
}
