import type { PACKAGE_TYPES, ShippingPackage } from '@commerce/contracts';
import { packageMessages as m } from './package-messages';

// The package form of F17 §12.6: values as typed, the payload of `shipping_package.create` and
// `update`, the §5.11 checks the dialog shows before sending, and the quick-add presets.

export type PackageType = (typeof PACKAGE_TYPES)[number];

export type PackageValues = {
  name: string;
  type: PackageType;
  inner_l: string;
  inner_w: string;
  inner_h: string;
  outer_l: string;
  outer_w: string;
  outer_h: string;
  tare: string;
  max_weight: string;
  codes: string;
  is_default: boolean;
  is_active: boolean;
  sort: string;
};

export type PackagePayload = {
  name: string;
  type: PackageType;
  inner: { length_mm: string; width_mm: string; height_mm: string };
  outer: { length_mm: string; width_mm: string; height_mm: string } | null;
  tare_weight_grams: string;
  max_weight_grams: string | null;
  carrier_package_codes: Record<string, string>;
  is_default: boolean;
  is_active: boolean;
  sort: number;
};

/** A field of the form and the message of what is wrong with it. */
export type PackageIssue = {
  field: keyof PackageValues;
  message: (typeof m.form)[keyof typeof m.form];
};

/** Drops the trailing zeros the API shows (`300.00` → `300`). */
const plain = (value: string) => value.replace(/\.?0+$/, '');

export function packageToValues(pkg?: ShippingPackage | null): PackageValues {
  return {
    name: pkg?.name ?? '',
    type: pkg?.type ?? 'box',
    inner_l: pkg ? plain(pkg.inner.length_mm) : '',
    inner_w: pkg ? plain(pkg.inner.width_mm) : '',
    inner_h: pkg ? plain(pkg.inner.height_mm) : '',
    outer_l: pkg?.outer ? plain(pkg.outer.length_mm) : '',
    outer_w: pkg?.outer ? plain(pkg.outer.width_mm) : '',
    outer_h: pkg?.outer ? plain(pkg.outer.height_mm) : '',
    tare: pkg ? plain(pkg.tare_weight_grams) : '0',
    max_weight: pkg?.max_weight_grams ? plain(pkg.max_weight_grams) : '',
    codes: Object.entries(pkg?.carrier_package_codes ?? {})
      .map(([carrier, code]) => `${carrier}=${code}`)
      .join('\n'),
    is_default: pkg?.is_default ?? false,
    is_active: pkg?.is_active ?? true,
    sort: String(pkg?.sort ?? 0),
  };
}

const MEASURE = /^\d{1,9}(\.\d{1,3})?$/;
const CODE_LINE = /^([a-z0-9_]{2,40})\s*=\s*(\S.{0,49})$/;

const desc = (values: number[]) => [...values].sort((a, b) => b - a);

/** The payload, or the first problem of each field (§5.11). */
export function valuesToPayload(
  values: PackageValues,
): { ok: true; payload: PackagePayload } | { ok: false; issues: PackageIssue[] } {
  const issues: PackageIssue[] = [];
  const name = values.name.trim();
  if (name === '') issues.push({ field: 'name', message: m.form.required });
  const positive = (field: keyof PackageValues, raw: string) => {
    const text = raw.trim();
    if (!MEASURE.test(text) || Number(text) <= 0) {
      issues.push({ field, message: m.form.number });
      return null;
    }
    return text;
  };
  const inner = [
    positive('inner_l', values.inner_l),
    positive('inner_w', values.inner_w),
    positive('inner_h', values.inner_h),
  ];
  const outerRaw = [values.outer_l, values.outer_w, values.outer_h].map((value) => value.trim());
  let outer: (string | null)[] | null = null;
  if (outerRaw.some((value) => value !== '')) {
    if (outerRaw.some((value) => value === '')) {
      issues.push({ field: 'outer_l', message: m.form.outerIncomplete });
    } else {
      outer = [
        positive('outer_l', values.outer_l),
        positive('outer_w', values.outer_w),
        positive('outer_h', values.outer_h),
      ];
    }
  }
  if (outer && outer.every(Boolean) && inner.every(Boolean)) {
    const i = desc(inner.map(Number));
    const o = desc(outer.map(Number));
    if (o.some((side, index) => side < (i[index] ?? 0))) {
      issues.push({ field: 'outer_l', message: m.form.outerSmaller });
    }
  }
  const tare = values.tare.trim() === '' ? '0' : values.tare.trim();
  if (!MEASURE.test(tare)) issues.push({ field: 'tare', message: m.form.number });
  const max = values.max_weight.trim();
  if (max !== '') {
    if (!MEASURE.test(max) || Number(max) <= 0) {
      issues.push({ field: 'max_weight', message: m.form.number });
    } else if (MEASURE.test(tare) && Number(max) <= Number(tare)) {
      issues.push({ field: 'max_weight', message: m.form.maxBelowTare });
    }
  }
  const codes: Record<string, string> = {};
  for (const line of values.codes.split('\n')) {
    const text = line.trim();
    if (text === '') continue;
    const match = CODE_LINE.exec(text);
    if (!match) {
      issues.push({ field: 'codes', message: m.form.codesInvalid });
      break;
    }
    codes[match[1] as string] = (match[2] as string).trim();
  }
  const sort = Number.parseInt(values.sort.trim() || '0', 10);
  if (issues.length > 0) return { ok: false, issues };
  const [l, w, h] = inner as [string, string, string];
  return {
    ok: true,
    payload: {
      name,
      type: values.type,
      inner: { length_mm: l, width_mm: w, height_mm: h },
      outer: outer
        ? {
            length_mm: outer[0] as string,
            width_mm: outer[1] as string,
            height_mm: outer[2] as string,
          }
        : null,
      tare_weight_grams: tare,
      max_weight_grams: max === '' ? null : max,
      carrier_package_codes: codes,
      is_default: values.is_default,
      is_active: values.is_active,
      sort: Number.isNaN(sort) ? 0 : sort,
    },
  };
}

export type PackagePreset = {
  key: keyof typeof m.presets;
  type: PackageType;
  inner: [string, string, string];
  codes?: Record<string, string>;
  max_weight?: string;
};

/** Quick-add presets of §12.6 (InPost locker sizes and three plain boxes), inner sides in mm. */
export const PACKAGE_PRESETS: readonly PackagePreset[] = [
  {
    key: 'inpostA',
    type: 'box',
    inner: ['640', '380', '80'],
    codes: { inpost: 'A' },
    max_weight: '25000',
  },
  {
    key: 'inpostB',
    type: 'box',
    inner: ['640', '380', '190'],
    codes: { inpost: 'B' },
    max_weight: '25000',
  },
  {
    key: 'inpostC',
    type: 'box',
    inner: ['640', '380', '410'],
    codes: { inpost: 'C' },
    max_weight: '25000',
  },
  { key: 'small', type: 'box', inner: ['300', '200', '100'] },
  { key: 'medium', type: 'box', inner: ['400', '300', '200'] },
  { key: 'large', type: 'box', inner: ['600', '400', '400'] },
];

/** The form values of a preset; `name` is its label in the user's language. */
export function presetToValues(preset: PackagePreset, name: string): PackageValues {
  return {
    ...packageToValues(null),
    name,
    type: preset.type,
    inner_l: preset.inner[0],
    inner_w: preset.inner[1],
    inner_h: preset.inner[2],
    max_weight: preset.max_weight ?? '',
    codes: Object.entries(preset.codes ?? {})
      .map(([carrier, code]) => `${carrier}=${code}`)
      .join('\n'),
  };
}
