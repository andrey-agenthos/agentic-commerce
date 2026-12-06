import type { FilterChip } from '../../../shared/list';

const list = (value: FilterChip['value']): string[] =>
  (Array.isArray(value) ? value : [value]).map(String).filter((item) => item !== '');

/**
 * Maps the chips of the customers list to the operation's inputs (F14 §9.2): scalar fields stay in
 * `filter`; `status`, `tags` and `country` are separate arguments of `customer.list`.
 */
export function mapCustomerFilters(chips: readonly FilterChip[]): {
  filter: FilterChip[];
  extra: Record<string, unknown>;
} {
  const filter: FilterChip[] = [];
  const extra: Record<string, unknown> = {};
  for (const chip of chips) {
    switch (chip.field) {
      case 'status':
        extra['status'] = list(chip.value);
        break;
      case 'tags':
        extra['tags_any'] = list(chip.value).map((tag) => tag.toLowerCase());
        break;
      case 'country':
        extra['countries'] = list(chip.value).map((code) => code.toUpperCase());
        break;
      default:
        filter.push(chip);
    }
  }
  return { filter, extra };
}
