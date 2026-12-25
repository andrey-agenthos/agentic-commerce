import type { discountSimulate } from '@commerce/contracts';
import type { z } from 'zod';

export type SimulateInput = z.input<typeof discountSimulate.input>;

export type SimLine = { variant_id: string; name: string; quantity: string; price: string };
export type SimCustomer = { id: string; label: string } | null;

/** The cart builder of §12.6, as typed (strings until it is sent). */
export type SimForm = {
  channel: string;
  customer: SimCustomer;
  email: string;
  groups: { id: string; label: string }[];
  lines: SimLine[];
  country: string;
  shippingPrice: string;
  codes: string[];
  at: string;
  includeDrafts: boolean;
  ignoreLimits: boolean;
  /** `promotion_ids_only` when opened from a promotion's Test button. */
  only: { id: string; name: string } | null;
};

const MONEY = /^\d{1,15}(\.\d{1,4})?$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export const emptyForm = (channel: string): SimForm => ({
  channel,
  customer: null,
  email: '',
  groups: [],
  lines: [],
  country: '',
  shippingPrice: '',
  codes: [],
  at: '',
  includeDrafts: false,
  ignoreLimits: false,
  only: null,
});

const quantityOf = (raw: string) => {
  const value = Number(raw.trim());
  return Number.isInteger(value) && value >= 1 && value <= 100_000 ? value : null;
};

/** The fields that block a run: each line's quantity and price, the email, country and shipping. */
export function formProblems(form: SimForm): string[] {
  const problems: string[] = [];
  if (form.channel === '') problems.push('channel');
  if (form.lines.length === 0) problems.push('lines');
  form.lines.forEach((line, index) => {
    if (quantityOf(line.quantity) === null) problems.push(`lines.${String(index)}.quantity`);
    if (line.price.trim() !== '' && !MONEY.test(line.price.trim())) {
      problems.push(`lines.${String(index)}.price`);
    }
  });
  if (form.customer === null && form.email.trim() !== '' && !EMAIL.test(form.email.trim())) {
    problems.push('email');
  }
  if (form.country.trim() !== '' && !/^[A-Za-z]{2}$/.test(form.country.trim())) {
    problems.push('country');
  }
  if (form.shippingPrice.trim() !== '' && !MONEY.test(form.shippingPrice.trim())) {
    problems.push('shipping');
  }
  return problems;
}

/** `discount.simulate` input of a valid form (call `formProblems` first). */
export function toSimulateInput(form: SimForm): SimulateInput {
  const country = form.country.trim().toUpperCase();
  const price = form.shippingPrice.trim();
  const email = form.email.trim();
  return {
    channel: form.channel,
    ...(form.customer ? { customer_id: form.customer.id } : email ? { customer_email: email } : {}),
    customer_group_ids: form.groups.map((group) => group.id),
    lines: form.lines.map((line) => ({
      variant_id: line.variant_id,
      quantity: quantityOf(line.quantity) ?? 1,
      ...(line.price.trim() ? { base_unit_price_override: line.price.trim() } : {}),
    })),
    ...(country || price
      ? {
          shipping: {
            ...(country ? { country } : {}),
            ...(price ? { price_override: price } : {}),
          },
        }
      : {}),
    voucher_codes: form.codes,
    ...(form.at ? { at: form.at } : {}),
    include_drafts: form.includeDrafts,
    ignore_limits: form.ignoreLimits,
    promotion_ids_only: form.only ? [form.only.id] : [],
  };
}

/** A code as the engine normalizes it (§8.8.1): trimmed, inner spaces removed, upper case. */
export const normalizeCode = (raw: string) => raw.replace(/\s+/g, '').toUpperCase();
