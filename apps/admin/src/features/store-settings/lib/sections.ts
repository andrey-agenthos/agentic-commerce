import { NUMBER_FORMAT_KINDS, type StoreSettings } from '@commerce/contracts';
import type { FieldDef } from './fields';
import { getPath } from './paths';
import { settingsMessages as msg } from './messages';

export type SectionDef = {
  fields: readonly FieldDef[];
  /** Adjusts the payload the generic conversion produced (compound values the form splits up). */
  finalize?: (payload: Record<string, unknown>, settings: StoreSettings) => Record<string, unknown>;
};

const text = (name: string, label: FieldDef['label'], nullable = true): FieldDef => ({
  name,
  label,
  kind: 'text',
  nullable,
});

export const GENERAL: SectionDef = {
  fields: [
    text('store_name', msg.general.store_name, false),
    {
      name: 'store_description',
      label: msg.general.store_description,
      kind: 'textarea',
      nullable: true,
    },
    text('header_text', msg.general.header_text),
    text('support_email', msg.general.support_email),
    text('support_phone', msg.general.support_phone),
    text('support_url', msg.general.support_url),
    text('support_hours', msg.general.support_hours),
    text('timezone', msg.general.timezone, false),
    text('default_country', msg.general.default_country, false),
    {
      name: 'weight_unit',
      label: msg.general.weight_unit,
      kind: 'select',
      options: ['g', 'kg', 'lb', 'oz'].map((value) => ({ value })),
    },
    {
      name: 'dimension_unit',
      label: msg.general.dimension_unit,
      kind: 'select',
      options: ['mm', 'cm', 'm', 'in', 'ft'].map((value) => ({ value })),
    },
    { name: 'week_start', label: msg.general.week_start, kind: 'number' },
  ],
};

const ADDRESS_FIELDS = ['street_address_1', 'city', 'postal_code', 'country'] as const;
const LEGAL_LINKS = ['terms', 'privacy', 'returns', 'shipping', 'imprint', 'cookies'] as const;

export const LEGAL: SectionDef = {
  fields: [
    text('legal_name', msg.legal.legal_name),
    text('legal_form', msg.legal.legal_form),
    text('company_registration_number', msg.legal.company_registration_number),
    text('registration_authority', msg.legal.registration_authority),
    text('vat_id', msg.legal.vat_id),
    ...ADDRESS_FIELDS.map((key) => text(`legal_address.${key}`, msg.legal[key])),
    ...LEGAL_LINKS.map((key) => text(`legal_links.${key}.url`, msg.legal[key])),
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
      }),
    ),
    {
      name: 'email_font',
      label: msg.branding.email_font,
      kind: 'select',
      options: FONTS.map(([value, label]) => ({ value, label })),
    },
    {
      name: 'email_footer_text',
      label: msg.branding.email_footer_text,
      kind: 'textarea',
      nullable: true,
    },
    text('logo_asset_id', msg.branding.logo_asset_id),
    text('logo_dark_asset_id', msg.branding.logo_dark_asset_id),
    text('icon_asset_id', msg.branding.icon_asset_id),
    text('email_header_asset_id', msg.branding.email_header_asset_id),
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
      options: RESETS.map(([value, label]) => ({ value, label })),
    },
    {
      name: `number_formats.${kind}.scope`,
      label: msg.numbering.scope,
      kind: 'select',
      options: SCOPES.map(([value, label]) => ({ value, label })),
    },
  ]),
};

const RETENTION_KEYS = [
  ['abandoned_checkout_days', false],
  ['guest_profile_inactivity_days', true],
  ['customer_inactivity_anonymize_days', true],
  ['order_pii_anonymize_after_days', true],
  ['tracked_event_days', false],
  ['message_body_days', false],
  ['staff_notification_days', false],
  ['translation_job_item_days', false],
  ['exchange_rate_history_days', true],
] as const;

export const RETENTION: SectionDef = {
  fields: RETENTION_KEYS.map(([key, nullable]): FieldDef => ({
    name: `data_retention.${key}`,
    label: msg.retention[key],
    kind: 'number',
    nullable,
    ...(nullable ? { hint: msg.hints.blankIsOff } : {}),
  })),
};
