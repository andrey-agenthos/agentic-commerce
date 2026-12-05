// The ranking and composition of the ⌘K palette (F25.12); the overlay itself lives in the app shell.
export { bestScore, fuzzyScore, normalizeText } from './ranking';
export {
  composePalette,
  parseQuery,
  type PaletteEntry,
  type PaletteKind,
  type PaletteMode,
  type PaletteSection,
  type PaletteVisit,
} from './palette-model';
