import type { ProductCatalogFilter } from '../api/catalog-contracts';
import type { FilterChip } from '../../../shared/list';

const CATALOG_PREFIX = 'catalog.';

const list = (value: FilterChip['value']): string[] =>
  (Array.isArray(value) ? value : [value]).map(String).filter((item) => item !== '');

/**
 * Maps the chips of the product list to the operation's inputs (F07 §9.2.1): scalar fields stay
 * in `filter`; chips named `catalog.*` become `catalog_filter`. Chips that need a channel and have
 * none are left out (the filter editors say "selected channel").
 */
export function mapProductFilters(
  chips: readonly FilterChip[],
  context: { channel: string | undefined },
): { filter: FilterChip[]; extra: Record<string, unknown> } {
  const filter: FilterChip[] = [];
  const catalog: ProductCatalogFilter = {};
  const { channel } = context;
  for (const chip of chips) {
    if (!chip.field.startsWith(CATALOG_PREFIX)) {
      filter.push(chip);
      continue;
    }
    switch (chip.field.slice(CATALOG_PREFIX.length)) {
      case 'missing':
        catalog.missing = list(chip.value);
        break;
      case 'categories':
        catalog.categories = {
          ids: list(chip.value),
          include_descendants: true,
          match: 'primary_or_additional',
        };
        break;
      case 'availability':
        if (channel) {
          catalog.channel_availability = {
            channel,
            state: list(chip.value) as NonNullable<
              ProductCatalogFilter['channel_availability']
            >['state'],
          };
        }
        break;
      case 'on_sale':
        if (channel) catalog.on_sale = { channel, value: chip.value === true };
        break;
      case 'price': {
        if (!channel) break;
        const [from, to] = Array.isArray(chip.value) ? chip.value : [chip.value, chip.value];
        catalog.price = {
          channel,
          kind: 'effective',
          ...(chip.op === 'between' || chip.op === 'gte' ? { gte: String(from) } : {}),
          ...(chip.op === 'between' ? { lte: String(to) } : {}),
          ...(chip.op === 'lte' ? { lte: String(from) } : {}),
        };
        break;
      }
      default:
        break;
    }
  }
  return {
    filter,
    // A GET list carries the object as JSON text (F04 9.3.3).
    extra: Object.keys(catalog).length > 0 ? { catalog_filter: JSON.stringify(catalog) } : {},
  };
}
