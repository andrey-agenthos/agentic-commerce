import { NUMBER_FORMAT_KINDS, type StoreSettings } from '@commerce/contracts';
import type { FieldDef } from './fields';
import { getPath } from './paths';
import { settingsMessages as msg } from './messages';

export type SectionDef = {
  fields: readonly FieldDef[];
  /** Adjusts the payload the generic conversion produced (compound values the form splits up). */
  finalize?: (payload: Record<string, unknown>, settings: StoreSettings) => Record<string, unknown>;
};

const text = (
  name: string,
  label: FieldDef['label'],
  nullable = true,
  more: Partial<FieldDef> = {},
): FieldDef => ({ name, label, kind: 'text', nullable, ...more });

const WEEKDAYS = [
  ['1', msg.general.monday],
  ['2', msg.general.tuesday],
  ['3', msg.general.wednesday],
  ['4', msg.general.thursday],
  ['5', msg.general.friday],
  ['6', msg.general.saturday],
  ['7', msg.general.sunday],
] as const;

const WEIGHTS = [
  ['g', msg.general.grams],
  ['kg', msg.general.kilograms],
  ['lb', msg.general.pounds],
  ['oz', msg.general.ounces],
] as const;

const DIMENSIONS = [
  ['mm', msg.general.millimetres],
  ['cm', msg.general.centimetres],
  ['m', msg.general.metres],
  ['in', msg.general.inches],
  ['ft', msg.general.feet],
] as const;

const options = (list: readonly (readonly [string, FieldDef['label']])[]) =>
  list.map(([value, label]) => ({ value, label }));

export const GENERAL: SectionDef = {
  fields: [
    text('store_name', msg.general.store_name, false, {
      hint: msg.general.store_name_hint,
      invalid: msg.general.store_name_invalid,
      maxLength: 100,
    }),
    {
      name: 'store_description',
      label: msg.general.store_description,
      kind: 'textarea',
      nullable: true,
      hint: msg.general.store_description_hint,
      maxLength: 500,
    },
    text('header_text', msg.general.header_text, true, {
      hint: msg.general.header_text_hint,
      placeholder: msg.general.header_text_example,
      maxLength: 200,
    }),
    text('support_email', msg.general.support_email, true, {
      invalid: msg.general.support_email_invalid,
      inputMode: 'email',
    }),
    text('support_phone', msg.general.support_phone, true, {
      hint: msg.general.support_phone_hint,
      invalid: msg.general.support_phone_invalid,
      placeholder: msg.general.support_phone_example,
      inputMode: 'tel',
    }),
    text('support_url', msg.general.support_url, true, {
      invalid: msg.general.url_invalid,
      placeholder: msg.general.support_url_example,
      inputMode: 'url',
    }),
    text('support_hours', msg.general.support_hours, true, {
      placeholder: msg.general.support_hours_example,
      maxLength: 200,
    }),
    {
      name: 'timezone',
      label: msg.general.timezone,
      kind: 'timezone',
      hint: msg.general.timezone_hint,
    },
    {
      name: 'default_country',
      label: msg.general.default_country,
      kind: 'country',
      hint: msg.general.default_country_hint,
    },
    {
      name: 'weight_unit',
      label: msg.general.weight_unit,
      kind: 'select',
      options: options(WEIGHTS),
    },
    {
      name: 'dimension_unit',
      label: msg.general.dimension_unit,
      kind: 'select',
      options: options(DIMENSIONS),
    },
    {
      name: 'week_start',
      label: msg.general.week_start,
      kind: 'select',
      numeric: true,
      options: options(WEEKDAYS),
    },
  ],
};

const ADDRESS_FIELDS = ['street_address_1', 'city', 'postal_code', 'country'] as const;
export const LEGAL_LINKS = [
  'terms',
  'privacy',
  'returns',
  'shipping',
  'imprint',
  'cookies',
] as const;

export const LEGAL: SectionDef = {
  fields: [
    text('legal_name', msg.legal.legal_name, true, { hint: msg.legal.legal_name_hint }),
    text('legal_form', msg.legal.legal_form, true, {
      hint: msg.legal.legal_form_hint,
      maxLength: 64,
    }),
    text('company_registration_number', msg.legal.company_registration_number),
    text('registration_authority', msg.legal.registration_authority, true, {
      hint: msg.legal.registration_authority_hint,
      maxLength: 256,
    }),
    text('vat_id', msg.legal.vat_id, true, {
      hint: msg.legal.vat_id_hint,
      invalid: msg.legal.vat_id_invalid,
      maxLength: 32,
    }),
    ...ADDRESS_FIELDS.map((key): FieldDef => ({
      name: `legal_address.${key}`,
      label: msg.legal[key],
      kind: key === 'country' ? 'country' : 'text',
      nullable: true,
    })),
    ...LEGAL_LINKS.map((key) =>
      text(`legal_links.${key}.url`, msg.legal[key], true, {
        invalid: msg.general.url_invalid,
        inputMode: 'url',
      }),
    ),
  ],
  finalize(payload, settings) {
    const result = { ...payload };
    const address = result['legal_address'] as Record<string, unknown> | undefined;
    if (address && Object.values(address).every((value) => value === null)) {
      result['legal_address'] = null;
    } else if (address && settings.legal_address) {
      // Keep the parts of the address the form does not show (second line, phone, …).
      result['legal_address'] = { ...settings.legal_address, ...address };
    }
    const links = (result['legal_links'] ?? {}) as Record<string, { url: string | null }>;
    const next: Record<string, unknown> = {};
    for (const key of LEGAL_LINKS) {
      const url = links[key]?.url ?? null;
      const before = getPath(settings.legal_links, key) as { type?: string } | undefined;
      // A page or asset link has no URL in this form: leaving the field blank must not remove it.
      if (url === null && before?.type !== 'url') continue;
      next[key] = url === null ? null : { type: 'url', url };
    }
    result['legal_links'] = next;
    return result;
  },
};

const FONTS = [
  ['system_sans', msg.branding.fontSystemSans],
  ['system_serif', msg.branding.fontSystemSerif],
  ['inter', msg.branding.fontInter],
  ['georgia', msg.branding.fontGeorgia],
  ['arial', msg.branding.fontArial],
] as const;

export const BRANDING: SectionDef = {
  fields: [
    ...(['primary', 'accent', 'background', 'text', 'button_text'] as const).map(
      (key): FieldDef => ({
        name: `brand_colors.${key}`,
        label: msg.branding[key],
        kind: 'color',
        hint: msg.brandingHints[key],
        invalid: msg.branding.colorInvalid,
      }),
    ),
    {
      name: 'email_font',
      label: msg.branding.email_font,
      kind: 'select',
      options: options(FONTS),
      hint: msg.branding.email_font_hint,
    },
    {
      name: 'email_footer_text',
      label: msg.branding.email_footer_text,
      kind: 'textarea',
      nullable: true,
      hint: msg.branding.email_footer_hint,
      maxLength: 1000,
    },
    {
      name: 'logo_asset_id',
      label: msg.branding.logo_asset_id,
      kind: 'image',
      nullable: true,
      hint: msg.brandingHints.logo,
    },
    {
      name: 'logo_dark_asset_id',
      label: msg.branding.logo_dark_asset_id,
      kind: 'image',
      nullable: true,
      hint: msg.brandingHints.logo_dark,
    },
    {
      name: 'icon_asset_id',
      label: msg.branding.icon_asset_id,
      kind: 'image',
      nullable: true,
      hint: msg.brandingHints.icon,
    },
    {
      name: 'email_header_asset_id',
      label: msg.branding.email_header_asset_id,
      kind: 'image',
      nullable: true,
      hint: msg.brandingHints.email_header,
    },
  ],
};

const RESETS = [
  ['never', msg.numbering.resetNever],
  ['yearly', msg.numbering.resetYearly],
  ['monthly', msg.numbering.resetMonthly],
  ['per_order', msg.numbering.resetPerOrder],
] as const;
const SCOPES = [
  ['environment', msg.numbering.scopeEnvironment],
  ['channel', msg.numbering.scopeChannel],
  ['order', msg.numbering.scopeOrder],
] as const;

export const NUMBERING: SectionDef = {
  fields: NUMBER_FORMAT_KINDS.flatMap((kind): FieldDef[] => [
    text(`number_formats.${kind}.format`, msg.numbering.format, false),
    { name: `number_formats.${kind}.start`, label: msg.numbering.start, kind: 'number' },
    {
      name: `number_formats.${kind}.reset`,
      label: msg.numbering.reset,
      kind: 'select',
      options: options(RESETS),
    },
    {
      name: `number_formats.${kind}.scope`,
      label: msg.numbering.scope,
      kind: 'select',
      options: options(SCOPES),
    },
  ]),
};

/** Every retention rule with the days it accepts (F05 §5.1.5); `optional` ones can be off. */
export const RETENTION_RULES = [
  { key: 'abandoned_checkout_days', min: 7, max: 730, optional: false, suggested: 90 },
  { key: 'guest_profile_inactivity_days', min: 180, max: 3650, optional: true, suggested: 730 },
  {
    key: 'customer_inactivity_anonymize_days',
    min: 365,
    max: 3650,
    optional: true,
    suggested: 1095,
  },
  { key: 'order_pii_anonymize_after_days', min: 1825, max: 7300, optional: true, suggested: 3650 },
  { key: 'tracked_event_days', min: 30, max: 3650, optional: false, suggested: 395 },
  { key: 'message_body_days', min: 7, max: 730, optional: false, suggested: 90 },
  { key: 'staff_notification_days', min: 30, max: 365, optional: false, suggested: 90 },
  { key: 'translation_job_item_days', min: 30, max: 730, optional: false, suggested: 180 },
  { key: 'exchange_rate_history_days', min: 365, max: 3650, optional: true, suggested: 1095 },
] as const;
export type RetentionRule = (typeof RETENTION_RULES)[number];

/** Rules that remove personal data for good once they run. */
export const ANONYMIZING_RULES = [
  'guest_profile_inactivity_days',
  'customer_inactivity_anonymize_days',
  'order_pii_anonymize_after_days',
] as const satisfies readonly RetentionRule['key'][];

export const RETENTION: SectionDef = {
  fields: RETENTION_RULES.map(({ key, optional }): FieldDef => ({
    name: `data_retention.${key}`,
    label: msg.retention[key],
    kind: 'number',
    nullable: optional,
    invalid: msg.retention.outOfRange,
  })),
};
