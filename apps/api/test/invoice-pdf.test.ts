import type { schema } from '@commerce/db';
import { describe, expect, it } from 'vitest';
import {
  invoiceSheet,
  renderInvoicePdf,
  type InvoiceDocument,
  type InvoiceLanguage,
} from '../src/orders/invoice-pdf.js';

/** F18.13 the internal invoice renderer (§8.16, BR-F18-70): what the PDF says and that it is one. */

const line = {
  name: 'Trenažer „Čučanj“ — crni',
  sku: 'TRN-1',
  quantity: 2,
  unit_net: '1042.74',
  tax_rate: '17.00',
  net: '2085.47',
  tax: '354.53',
  gross: '2440.00',
};

const content: schema.InvoiceContent = {
  seller: {
    name: 'Fitnes oprema',
    legal_name: 'Olymp Sport',
    legal_form: 'd.o.o.',
    company_registration_number: '4400123450001',
    registration_authority: null,
    vat_id: '400123450001',
    company_identifiers: [
      { type: 'other', value: 'MB 11223344' },
      { type: 'eori', value: 'BA123' },
    ],
    address: {
      street_address_1: 'Ulica 1',
      postal_code: '78000',
      city: 'Banja Luka',
      country: 'BA',
    },
    email: 'info@example.com',
    phone: null,
  },
  buyer: {
    first_name: 'Željko',
    last_name: 'Đurić',
    company_name: null,
    street_address_1: 'Ćirila i Metodija 5',
    postal_code: '71000',
    city: 'Sarajevo',
    country: 'BA',
    email: 'kupac@example.com',
  },
  lines: [line],
  shipping: { name: 'Dostava', net: '8.55', tax: '1.45', gross: '10.00', tax_rate: '17.00' },
  discount_amount: '60.00',
  adjustment_amount: '0.00',
  tax_summary: [{ tax_rate: '17.00', net: '2094.02', tax: '355.98', gross: '2450.00' }],
  totals: { net: '2094.02', tax: '355.98', gross: '2450.00' },
  payment: { status: 'none', method: null, paid_at: null },
  notes: null,
};

const invoice: InvoiceDocument = {
  kind: 'invoice',
  number: 'FV/12/12/2026',
  currency: 'BAM',
  issuedOn: '2026-12-25',
  saleDate: '2026-12-24',
  dueOn: '2027-01-08',
  orderNumber: '1042',
  correctsNumber: null,
  content,
};

/** English sources with the locale's numbers and dates. */
const language = (locale: string): InvoiceLanguage => ({
  locale,
  timeZone: 'Europe/Sarajevo',
  text: (message, params = {}) =>
    message.source.replaceAll(/\{(\w+)\}/g, (_, name: string) => String(params[name] ?? '')),
});

describe('invoiceSheet', () => {
  it('lists seller, buyer, lines, shipping, tax per rate and totals', () => {
    const sheet = invoiceSheet(invoice, language('en'));
    expect(sheet.title).toBe('Invoice FV/12/12/2026');
    expect(sheet.facts).toEqual([
      { label: 'Order', value: '1042' },
      { label: 'Issue date', value: 'Dec 25, 2026' },
      { label: 'Date of supply', value: 'Dec 24, 2026' },
      { label: 'Payment due', value: 'Jan 8, 2027' },
    ]);
    expect(sheet.parties[0]?.lines).toEqual([
      'Olymp Sport d.o.o.',
      'Ulica 1',
      '78000 Banja Luka',
      'Bosnia & Herzegovina',
      'Company ID: 4400123450001',
      'VAT ID: 400123450001',
      'MB 11223344',
      'EORI: BA123',
      'info@example.com',
    ]);
    expect(sheet.parties[1]?.lines).toEqual([
      'Željko Đurić',
      'Ćirila i Metodija 5',
      '71000 Sarajevo',
      'Bosnia & Herzegovina',
      'kupac@example.com',
    ]);
    expect(sheet.rows).toEqual([
      {
        name: line.name,
        sku: 'TRN-1',
        cells: ['2', '1,042.74', '17', '2,085.47', '354.53', '2,440.00'],
      },
      { name: 'Dostava', sku: null, cells: ['', '', '17', '8.55', '1.45', '10.00'] },
    ]);
    expect(sheet.taxes).toEqual([['17', '2,094.02', '355.98', '2,450.00']]);
    expect(sheet.totals.at(-1)?.value).toMatch(/2,450\.00/);
    expect(sheet.notes).toEqual([expect.stringContaining('60.00')]);
  });

  it('shows the payment of a paid order instead of the due date', () => {
    const paid = {
      ...invoice,
      content: {
        ...content,
        payment: { status: 'full', method: 'Visa •4242', paid_at: '2026-12-24T23:30:00.000Z' },
      },
    };
    const labels = invoiceSheet(paid, language('en')).facts;
    expect(labels).not.toContainEqual(expect.objectContaining({ label: 'Payment due' }));
    expect(labels).toContainEqual({ label: 'Payment method', value: 'Visa •4242' });
    // The day in the store's time zone, not in UTC.
    expect(labels).toContainEqual({ label: 'Paid on', value: 'Dec 25, 2026' });
  });

  it('names the corrected invoice and the kept fees on a credit note', () => {
    const sheet = invoiceSheet(
      {
        ...invoice,
        kind: 'credit_note',
        number: 'KOR/1',
        correctsNumber: invoice.number,
        content: { ...content, adjustment_amount: '5.00' },
      },
      language('bs'),
    );
    expect(sheet.title).toBe('Credit note KOR/1');
    expect(sheet.subtitle).toBe('Corrects invoice FV/12/12/2026');
    expect(sheet.rows.at(-1)).toEqual({
      name: 'Adjustment',
      sku: null,
      cells: ['', '', '', '', '', '5,00'],
    });
  });

  it('a proforma says that it is not a tax invoice', () => {
    const sheet = invoiceSheet({ ...invoice, kind: 'proforma' }, language('en'));
    expect(sheet.notes.at(-1)).toBe('This is a proforma, not a tax invoice.');
    expect(sheet.facts.map((fact) => fact.label)).not.toContain('Date of supply');
  });
});

describe('renderInvoicePdf', () => {
  const pagesOf = (pdf: Buffer) => pdf.toString('latin1').match(/\/Type \/Page\b/g)?.length ?? 0;

  it('is a one-page PDF with its fonts embedded', async () => {
    const pdf = await renderInvoicePdf(invoice, language('bs'));
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
    expect(pagesOf(pdf)).toBe(1);
    expect(pdf.toString('latin1')).toContain('NotoSans');
  });

  it('continues a long order on more pages', async () => {
    const long = { ...invoice, content: { ...content, lines: Array<typeof line>(60).fill(line) } };
    expect(pagesOf(await renderInvoicePdf(long, language('bs')))).toBe(3);
  });
});
