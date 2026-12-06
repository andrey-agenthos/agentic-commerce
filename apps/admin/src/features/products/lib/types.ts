import type { ProductListItem } from '../api/catalog-contracts';
import type { ListRow } from '../../../shared/list';

export type ProductRow = ProductListItem & ListRow;
export type ProductListChannel = ProductListItem['channels'][number];
