// The voucher editor's form model (F13 §12.4): presets of the empty state, the draft the form
// edits and its conversion to and from `voucher.create` / `voucher.update`.
import type { VOUCHER_APPLICABILITY_ENTITIES, VOUCHER_TYPES, Voucher } from '@commerce/contracts';
import type { Picked, RewardValueType } from './builder';
import { asPredicate, simplify, type Json } from './predicate';

export type VoucherType = (typeof VOUCHER_TYPES)[number];
export type ApplicabilityEntity = (typeof VOUCHER_APPLICABILITY_ENTITIES)[number];
export type ApplicabilityRow = {
  mode: 'include' | 'exclude';
  entity_type: ApplicabilityEntity;
  entity_id: string;
  label: string;
  include_descendants: boolean;
};
export type ListingDraft = {
  reward_value: string;
  max_discount_amount: string;
  min_spent_amount: string;
};

export type VoucherDraft = {
  name: string;
  type: VoucherType;
  code_mode: 'shared' | 'unique';
  code: string;
  reward_value_type: RewardValueType;
  /** The percentage, shared by every channel (stored on the voucher). */
  reward_value: string;
  item_application: 'each_unit' | 'eligible_subtotal' | 'cheapest_unit';
  max_discounted_units: string;
  channel_ids: string[];
  listings: Record<string, ListingDraft>;
  applicability: ApplicabilityRow[];
  applicability_predicate: Json;
  gift_variants: Picked[];
  gift_quantity: number;
  promotion: Picked[];
  shipping_country_codes: string;
  min_quantity: string;
  eligible_groups: Picked[];
  excluded_groups: Picked[];
  new_customers_only: boolean;
  staff_only: boolean;
  requires_login: boolean;
  usage_limit: string;
  max_uses_per_customer: string;
  default_code_max_uses: string;
  starts_at: string;
  ends_at: string;
  combines_with_catalogue: boolean;
  combines_with_line: boolean;
  combines_with_order_promotions: boolean;
  combines_with_other_vouchers: boolean;
  combines_with_shipping: boolean;
  exclude_discounted_items: boolean;
  budget_amounts: Record<string, string>;
  personal_enabled: boolean;
  personal_prefix: string;
  personal_length: string;
  personal_validity_days: string;
  personal_max_codes: string;
  personal_reuse: boolean;
  show_in_customer_wallet: boolean;
};

export const PRESETS = ['welcome', 'free_shipping', 'influencer', 'blank'] as const;
export type Preset = (typeof PRESETS)[number];

export const emptyListing = (): ListingDraft => ({
  reward_value: '',
  max_discount_amount: '',
  min_spent_amount: '',
});

export function emptyVoucherDraft(channelIds: string[]): VoucherDraft {
  return {
    name: '',
    type: 'entire_order',
    code_mode: 'shared',
    code: '',
    reward_value_type: 'percentage',
    reward_value: '',
    item_application: 'each_unit',
    max_discounted_units: '',
    channel_ids: channelIds,
    listings: {},
    applicability: [],
    applicability_predicate: null,
    gift_variants: [],
    gift_quantity: 1,
    promotion: [],
    shipping_country_codes: '',
    min_quantity: '',
    eligible_groups: [],
    excluded_groups: [],
    new_customers_only: false,
    staff_only: false,
    requires_login: false,
    usage_limit: '',
    max_uses_per_customer: '',
    default_code_max_uses: '',
    starts_at: '',
    ends_at: '',
    combines_with_catalogue: true,
    combines_with_line: true,
    combines_with_order_promotions: true,
    combines_with_other_vouchers: false,
    combines_with_shipping: true,
    exclude_discounted_items: false,
    budget_amounts: {},
    personal_enabled: false,
    personal_prefix: '',
    personal_length: '8',
    personal_validity_days: '',
    personal_max_codes: '1',
    personal_reuse: true,
    show_in_customer_wallet: false,
  };
}

/** The quick presets of the vouchers empty state (F13 §12.3). */
export function presetDraft(preset: Preset, channelIds: string[]): VoucherDraft {
  const draft = emptyVoucherDraft(channelIds);
  switch (preset) {
    case 'welcome':
      return {
        ...draft,
        code: 'WELCOME10',
        reward_value: '10',
        new_customers_only: true,
        max_uses_per_customer: '1',
      };
    case 'free_shipping':
      return { ...draft, type: 'shipping', reward_value: '100' };
    case 'influencer':
      return { ...draft, code_mode: 'unique', reward_value: '15', default_code_max_uses: '' };
    case 'blank':
      return draft;
  }
}

const text = (value: string | null | undefined) => value ?? '';
const count = (value: number | null) => (value === null ? '' : String(value));
const int = (value: string) => (value.trim() === '' ? null : Number.parseInt(value.trim(), 10));
const orNull = (value: string) => (value.trim() === '' ? null : value.trim());
const picked = (ids: readonly string[]): Picked[] => ids.map((id) => ({ id, label: id }));

export function draftFromVoucher(voucher: Voucher): VoucherDraft {
  const personal = (voucher.personal_code_settings ?? null) as {
    prefix?: string;
    length?: number;
    validity_days?: number | null;
    max_codes_per_customer?: number;
    reuse_existing?: boolean;
  } | null;
  const percentage = voucher.reward_value_type === 'percentage';
  return {
    name: voucher.name,
    type: voucher.type,
    code_mode: voucher.code_mode,
    code: text(voucher.code),
    reward_value_type: voucher.reward_value_type ?? 'percentage',
    reward_value: percentage ? text(voucher.reward_value) : '',
    item_application: voucher.item_application,
    max_discounted_units: count(voucher.max_discounted_units),
    channel_ids: voucher.channel_listings.map((listing) => listing.channel_id),
    listings: Object.fromEntries(
      voucher.channel_listings.map((listing) => [
        listing.channel_id,
        {
          reward_value: text(listing.reward_value),
          max_discount_amount: text(listing.max_discount_amount),
          min_spent_amount: text(listing.min_spent_amount),
        },
      ]),
    ),
    applicability: voucher.applicability.map((row) => ({ ...row, label: row.entity_id })),
    applicability_predicate: voucher.applicability_predicate,
    gift_variants: picked(voucher.gift_variant_ids),
    gift_quantity: voucher.gift_quantity,
    promotion: voucher.promotion_id ? picked([voucher.promotion_id]) : [],
    shipping_country_codes: voucher.shipping_country_codes.join(', '),
    min_quantity: count(voucher.min_quantity),
    eligible_groups: picked(voucher.eligible_customer_group_ids),
    excluded_groups: picked(voucher.excluded_customer_group_ids),
    new_customers_only: voucher.new_customers_only,
    staff_only: voucher.staff_only,
    requires_login: voucher.requires_login,
    usage_limit: count(voucher.usage_limit),
    max_uses_per_customer: count(voucher.max_uses_per_customer),
    default_code_max_uses: count(voucher.default_code_max_uses),
    starts_at: text(voucher.starts_at),
    ends_at: text(voucher.ends_at),
    combines_with_catalogue: voucher.combines_with_catalogue,
    combines_with_line: voucher.combines_with_line,
    combines_with_order_promotions: voucher.combines_with_order_promotions,
    combines_with_other_vouchers: voucher.combines_with_other_vouchers,
    combines_with_shipping: voucher.combines_with_shipping,
    exclude_discounted_items: voucher.exclude_discounted_items,
    budget_amounts: { ...voucher.budget_amounts },
    personal_enabled: personal !== null,
    personal_prefix: personal?.prefix ?? '',
    personal_length: String(personal?.length ?? 8),
    personal_validity_days:
      personal?.validity_days === null || personal?.validity_days === undefined
        ? ''
        : String(personal.validity_days),
    personal_max_codes: String(personal?.max_codes_per_customer ?? 1),
    personal_reuse: personal?.reuse_existing ?? true,
    show_in_customer_wallet: voucher.show_in_customer_wallet,
  };
}

/** Does the type carry a value (percentage or amount)? Gifts and promotion unlocks do not. */
export const hasValue = (type: VoucherType) => type !== 'free_gift' && type !== 'promotion';

/** The fields `voucher.create` and `voucher.update` share. */
export function voucherDraftToPayload(draft: VoucherDraft) {
  const valued = hasValue(draft.type);
  const percentage = valued && draft.reward_value_type === 'percentage';
  return {
    name: draft.name.trim(),
    type: draft.type,
    code_mode: draft.code_mode,
    reward_value_type: valued ? draft.reward_value_type : null,
    reward_value: percentage ? orNull(draft.reward_value) : null,
    item_application: draft.item_application,
    max_discounted_units: draft.type === 'specific_items' ? int(draft.max_discounted_units) : null,
    applicability_predicate:
      draft.type === 'specific_items' ? asPredicate(simplify(draft.applicability_predicate)) : null,
    applicability:
      draft.type === 'specific_items'
        ? draft.applicability.map((row) => ({
            mode: row.mode,
            entity_type: row.entity_type,
            entity_id: row.entity_id,
            include_descendants: row.include_descendants,
          }))
        : [],
    gift_variant_ids: draft.type === 'free_gift' ? draft.gift_variants.map((item) => item.id) : [],
    gift_quantity: draft.gift_quantity,
    promotion_id: draft.type === 'promotion' ? (draft.promotion[0]?.id ?? null) : null,
    shipping_country_codes:
      draft.type === 'shipping'
        ? draft.shipping_country_codes
            .split(',')
            .map((code) => code.trim().toUpperCase())
            .filter((code) => code.length === 2)
        : [],
    min_quantity: int(draft.min_quantity),
    eligible_customer_group_ids: draft.eligible_groups.map((item) => item.id),
    excluded_customer_group_ids: draft.excluded_groups.map((item) => item.id),
    new_customers_only: draft.new_customers_only,
    staff_only: draft.staff_only,
    requires_login: draft.requires_login,
    usage_limit: int(draft.usage_limit),
    max_uses_per_customer: int(draft.max_uses_per_customer),
    default_code_max_uses: int(draft.default_code_max_uses),
    starts_at: orNull(draft.starts_at),
    ends_at: orNull(draft.ends_at),
    combines_with_catalogue: draft.combines_with_catalogue,
    combines_with_line: draft.combines_with_line,
    combines_with_order_promotions: draft.combines_with_order_promotions,
    combines_with_other_vouchers: draft.combines_with_other_vouchers,
    combines_with_shipping: draft.combines_with_shipping,
    exclude_discounted_items: draft.exclude_discounted_items,
    budget_amounts: Object.fromEntries(
      draft.channel_ids
        .map((id) => [id, (draft.budget_amounts[id] ?? '').trim()] as const)
        .filter(([, amount]) => amount !== ''),
    ),
    personal_code_settings: draft.personal_enabled
      ? {
          ...(draft.personal_prefix.trim() === ''
            ? {}
            : { prefix: draft.personal_prefix.trim().toUpperCase() }),
          length: int(draft.personal_length) ?? 8,
          validity_days: int(draft.personal_validity_days),
          max_codes_per_customer: int(draft.personal_max_codes) ?? 1,
          reuse_existing: draft.personal_reuse,
        }
      : null,
    show_in_customer_wallet: draft.show_in_customer_wallet,
    channel_listings: draft.channel_ids.map((channelId) => {
      const listing = draft.listings[channelId] ?? emptyListing();
      return {
        channel_id: channelId,
        reward_value: valued && !percentage ? orNull(listing.reward_value) : null,
        max_discount_amount: percentage ? orNull(listing.max_discount_amount) : null,
        min_spent_amount: orNull(listing.min_spent_amount),
      };
    }),
  };
}

/** `voucher.create`: the shared fields plus the shared code. */
export function voucherCreatePayload(draft: VoucherDraft) {
  const code = draft.code.trim().toUpperCase();
  return {
    ...voucherDraftToPayload(draft),
    ...(draft.code_mode === 'shared' && code !== '' ? { code } : {}),
  };
}

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const ALNUM = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
const DIGITS = '0123456789';
export const CHARSETS = { crockford32: CROCKFORD, alnum_upper: ALNUM, digits: DIGITS } as const;

/** A sample shared code for the "Generate" button: 8 characters without look-alikes. */
export function randomCode(random: () => number = Math.random, length = 8): string {
  return Array.from(
    { length },
    () => CROCKFORD[Math.floor(random() * CROCKFORD.length)] ?? 'X',
  ).join('');
}

export type GenerateValues = {
  quantity: number;
  pattern: string;
  prefix: string;
  suffix: string;
  length: number;
  charset: keyof typeof CHARSETS;
};

/** How many random characters a generation uses, and a sample code (F13 §12.5 live sample). */
export function generationPreview(values: GenerateValues, random: () => number = Math.random) {
  const alphabet = CHARSETS[values.charset];
  const pick = () => alphabet[Math.floor(random() * alphabet.length)] ?? '0';
  const pattern = values.pattern.trim();
  const randomChars = pattern !== '' ? pattern.replace(/[^#]/g, '').length : values.length;
  const sample =
    pattern !== ''
      ? pattern.replace(/#/g, () => pick())
      : `${values.prefix}${Array.from({ length: values.length }, pick).join('')}${values.suffix}`;
  const space = alphabet.length ** randomChars;
  // §8.9: the random space must be at least 100 × the quantity (CODE_SPACE_TOO_SMALL).
  return { sample, space, safe: space >= 100 * values.quantity };
}

/** Rows of a pasted CSV for the import preview (no quoted commas; the server parses properly). */
export function parseCsvPreview(csv: string, limit = 20) {
  const lines = csv.split(/\r?\n/).filter((line) => line.trim() !== '');
  const header = (lines[0] ?? '').split(',').map((cell) => cell.trim().toLowerCase());
  const rows = lines.slice(1, limit + 1).map((line) => line.split(',').map((cell) => cell.trim()));
  return { header, rows, total: Math.max(0, lines.length - 1), hasCode: header.includes('code') };
}
