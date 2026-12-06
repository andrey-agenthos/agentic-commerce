import type { Movement, Stock } from '@commerce/contracts';
import type { ListRow } from '../../../shared/list';

export type StockRow = Stock & ListRow;
export type MovementRow = Movement & ListRow;
