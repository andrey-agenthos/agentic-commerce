import type { MessageDescriptor } from '../../../shared/i18n';
import { getPath, setPath } from './paths';

export type FieldKind = 'text' | 'textarea' | 'number' | 'select' | 'color';

export type FieldDef = {
  /** Dotted path in the settings object and in the update input. */
  name: string;
  label: MessageDescriptor;
  kind: FieldKind;
  /** `null` in the payload when the field is left blank. */
  nullable?: boolean;
  options?: readonly { value: string; label?: MessageDescriptor }[];
  hint?: MessageDescriptor;
};

/** What the form shows for the current settings: blank strings, never `null`. */
export function toFormValues(
  fields: readonly FieldDef[],
  settings: unknown,
): Record<string, unknown> {
  const values: Record<string, unknown> = {};
  for (const field of fields) {
    const value = getPath(settings, field.name);
    setPath(values, field.name, value === null || value === undefined ? '' : value);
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
    else if (field.kind === 'number') value = Number(raw);
    if (value !== undefined) setPath(payload, field.name, value);
  }
  return payload;
}
