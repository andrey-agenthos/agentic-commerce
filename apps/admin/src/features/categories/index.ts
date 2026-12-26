// The public surface of the categories feature (FE-02).
export { CategoriesPage } from './pages/categories-page';
export { categoryQuery } from './api/queries';
export { categoriesSearchSchema } from './lib/search';
export { categoryMessages } from './lib/messages';
export { CreateCategoryDialog } from './components/category-form';
export {
  allRows,
  keyboardPlace,
  placeOf,
  planMoves,
  refusalOf,
  searchRows,
  topmost,
  visibleRows,
  withMove,
} from './lib/tree';
