// The public surface of the inventory feature (FE-02).
export { StockPage } from './pages/stock-page';
export { MovementsPage } from './pages/movements-page';
export { AdjustPage } from './pages/adjust-page';
export { ReasonsPage } from './pages/reasons-page';
export { NotifyMePage } from './pages/notify-me-page';
export { TransfersPage } from './pages/transfers-page';
export { StocktakesPage } from './pages/stocktakes-page';
export { StocktakePage } from './pages/stocktake-page';
export { stocktakeQuery } from './api/count-queries';
export { VariantStockCard } from './components/variant-stock-card';
export { inventoryMessages } from './lib/messages';
export { transferMessages } from './lib/transfer-messages';
export { stocktakeMessages } from './lib/stocktake-messages';
import './lib/channel-tab';
