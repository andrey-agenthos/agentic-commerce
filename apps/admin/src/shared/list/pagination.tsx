import { useT } from '../i18n';
import { listMessages } from './messages';

type PaginationProps = {
  hasNext: boolean;
  /** A page after the first: Previous goes back one page, or to the first when the trail is unknown. */
  canGoBack: boolean;
  size: number;
  sizes: readonly number[];
  onPrevious: () => void;
  onNext: () => void;
  onSize: (size: number) => void;
};

/** Cursor-based paging: Previous / Next and the page size (20, 50, 100). */
export function Pagination({
  hasNext,
  canGoBack,
  size,
  sizes,
  onPrevious,
  onNext,
  onSize,
}: PaginationProps) {
  const t = useT();
  const buttonClass = 'border-border rounded border px-3 py-1 text-sm disabled:opacity-50';
  return (
    <nav aria-label={t(listMessages.pagination)} className="flex items-center gap-3 px-4 py-3">
      <button type="button" className={buttonClass} disabled={!canGoBack} onClick={onPrevious}>
        {t(listMessages.previous)}
      </button>
      <button type="button" className={buttonClass} disabled={!hasNext} onClick={onNext}>
        {t(listMessages.next)}
      </button>
      <label className="text-muted-fg ml-auto flex items-center gap-2 text-sm">
        {t(listMessages.pageSize)}
        <select
          className="border-border bg-panel rounded border px-2 py-1"
          value={size}
          onChange={(event) => {
            onSize(Number(event.target.value));
          }}
        >
          {sizes.map((option) => (
            <option key={option} value={option}>
              {option}
            </option>
          ))}
        </select>
      </label>
    </nav>
  );
}
