import type { MessageDescriptor } from '../../../shared/i18n';
import { getPath, setPath } from './paths';

export type FieldKind =
  'text' | 'textarea' | 'number' | 'select' | 'color' | 'image' | 'country' | 'timezone';

export type FieldDef = {
  /** Dotted path in the settings object and in the update input. */
  name: string;
  label: MessageDescriptor;
  kind: FieldKind;
  /** `null` in the payload when the field is left blank. */
  nullable?: boolean;
  options?: readonly { value: string; label?: MessageDescriptor }[];
  /** What the setting does or where the value shows up. */
  hint?: MessageDescriptor;
  /** Shown when the value does not fit, in place of the schema's own words. */
  invalid?: MessageDescriptor;
  /** An example in the empty field. */
  placeholder?: MessageDescriptor;
  maxLength?: number;
  /** A select whose values are numbers in the settings. */
  numeric?: boolean;
  /** The keyboard phones show; the format itself is checked by the contract schema. */
  inputMode?: 'email' | 'tel' | 'url';
};

/** What the form shows for the current settings: strings, blank for `null`. */
export function toFormValues(
  fields: readonly FieldDef[],
  settings: unknown,
): Record<string, unknown> {
  const values: Record<string, unknown> = {};
  for (const field of fields) {
    const value = getPath(settings, field.name);
    setPath(
      values,
      field.name,
      value === null || value === undefined
        ? ''
        : typeof value === 'number'
          ? String(value)
          : value,
    );
  }
  return values;
}

/**
 * The update input a form state stands for: blank → null for optional fields, numbers as numbers.
 * A blank required field stays `''`, so the contract schema reports it.
 */
export function toPayload(fields: readonly FieldDef[], values: unknown): Record<string, unknown> {
  const payload: Record<string, unknown> = {};
  for (const field of fields) {
    const raw = getPath(values, field.name);
    const blank = raw === '' || raw === undefined || raw === null || Number.isNaN(raw);
    let value: unknown = raw;
    if (blank) value = field.nullable === true ? null : field.kind === 'number' ? undefined : '';
    else if (field.kind === 'number' || field.numeric === true) value = Number(raw);
    if (value !== undefined) setPath(payload, field.name, value);
  }
  return payload;
}
