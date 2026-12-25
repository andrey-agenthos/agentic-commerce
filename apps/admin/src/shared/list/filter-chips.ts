import type { Scalar } from '@commerce/contracts';
import { labelOf, type FilterFieldDef } from './definition';
import type { FilterChip } from './list-state';
import { listMessages } from './messages';
import type { MessageDescriptor, Translate } from '../i18n';

const OP_MESSAGES: Record<string, MessageDescriptor> = listMessages.ops;

export function opMessage(op: string): MessageDescriptor {
  return OP_MESSAGES[op] ?? listMessages.ops.other;
}

function scalarText(value: Scalar, field: FilterFieldDef | undefined, t: Translate): string {
  const option = field?.options?.find((item) => item.value === String(value));
  if (option) return labelOf(t, option);
  if (typeof value === 'boolean') return t(value ? listMessages.yes : listMessages.no);
  return String(value);
}

/** "Status is Unfulfilled, Partially fulfilled" as one translated sentence (12.5 chips). */
export function chipText(
  chip: FilterChip,
  fields: readonly FilterFieldDef[],
  t: Translate,
): string {
  const field = fields.find((item) => item.key === chip.field);
  const values = Array.isArray(chip.value) ? chip.value : [chip.value];
  const value =
    chip.op === 'between'
      ? values.map((item) => scalarText(item, field, t)).join(' – ')
      : values.map((item) => scalarText(item, field, t)).join(', ');
  return t(listMessages.chip, {
    field: field ? labelOf(t, field) : chip.field,
    operator: t(opMessage(chip.op)),
    value,
  });
}
