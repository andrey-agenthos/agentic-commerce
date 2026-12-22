import { CUSTOMER_DETAILS, type CustomerDetail, type RichText } from '@commerce/contracts';

/** A detail as the merchant sees it inside a field: `[First name]`. */
export type Detail = CustomerDetail | 'store_name';
export type DetailLabels = Record<Detail, string>;

const DETAILS: readonly Detail[] = [...CUSTOMER_DETAILS, 'store_name'];

export const token = (detail: Detail, labels: DetailLabels) => `[${labels[detail]}]`;

export function partsToText(parts: RichText, labels: DetailLabels): string {
  return parts
    .map((part) => (part.type === 'text' ? part.value : token(part.detail, labels)))
    .join('');
}

/** The parts of a typed text; `fallbacks` are what each customer detail writes when unknown. */
export function textToParts(
  text: string,
  labels: DetailLabels,
  fallbacks: Partial<Record<CustomerDetail, string>>,
): RichText {
  const parts: RichText = [];
  let rest = text;
  while (rest !== '') {
    let first: { at: number; detail: Detail } | null = null;
    for (const detail of DETAILS) {
      const at = rest.indexOf(token(detail, labels));
      if (at >= 0 && (first === null || at < first.at)) first = { at, detail };
    }
    if (first === null) {
      parts.push({ type: 'text', value: rest });
      break;
    }
    if (first.at > 0) parts.push({ type: 'text', value: rest.slice(0, first.at) });
    parts.push(
      first.detail === 'store_name'
        ? { type: 'detail', detail: 'store_name' }
        : { type: 'detail', detail: first.detail, fallback: fallbacks[first.detail] ?? '' },
    );
    rest = rest.slice(first.at + token(first.detail, labels).length);
  }
  return parts;
}

export function fallbacksOf(parts: RichText): Partial<Record<CustomerDetail, string>> {
  const found: Partial<Record<CustomerDetail, string>> = {};
  for (const part of parts) {
    if (part.type === 'detail' && part.detail !== 'store_name')
      found[part.detail] ??= part.fallback;
  }
  return found;
}

/** True when every customer detail has a fallback (AC-F19-88). */
export const hasFallbacks = (parts: RichText) =>
  parts.every(
    (part) => part.type !== 'detail' || part.detail === 'store_name' || part.fallback.trim() !== '',
  );
