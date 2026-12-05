import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useT } from '../i18n';
import { Button } from '../ui';
import { listMessages } from './messages';

type PaginationProps = {
  /** "50 of 1,204 orders". */
  summary: string;
  /** The selected-count chip; null when nothing is selected. */
  selected: string | null;
  hasNext: boolean;
  /** A page after the first: Previous goes back one page, or to the first when the trail is unknown. */
  canGoBack: boolean;
  size: number;
  sizes: readonly number[];
  onPrevious: () => void;
  onNext: () => void;
  onSize: (size: number) => void;
};

/**
 * The fixed footer of the table region: "N of M", the selected count, rows per page and cursor
 * paging (design README §2). The keyboard hint sits here too, out of the way.
 */
export function Pagination({
  summary,
  selected,
  hasNext,
  canGoBack,
  size,
  sizes,
  onPrevious,
  onNext,
  onSize,
}: PaginationProps) {
  const t = useT();
  return (
    <nav
      aria-label={t(listMessages.pagination)}
      className="border-border bg-panel flex h-11 shrink-0 items-center gap-3 border-t px-4"
    >
      <span className="num text-muted-fg">{summary}</span>
      {selected ? (
        <span className="bg-accent glow-selected rounded-full px-2.5 py-0.5 text-xs font-medium text-white">
          {selected}
        </span>
      ) : null}
      <span className="text-muted-fg ml-auto hidden text-xs xl:block">
        {t(listMessages.keyboardHint)}
      </span>
      <label className="text-muted-fg flex items-center gap-2 text-xs">
        {t(listMessages.pageSize)}
        <select
          className="border-border-strong bg-bg h-7 rounded-md border px-1.5 text-xs"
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
      <span className="flex gap-1">
        <Button
          size="sm"
          aria-label={t(listMessages.previous)}
          disabled={!canGoBack}
          onClick={onPrevious}
        >
          <ChevronLeft aria-hidden="true" className="size-4" />
        </Button>
        <Button size="sm" aria-label={t(listMessages.next)} disabled={!hasNext} onClick={onNext}>
          <ChevronRight aria-hidden="true" className="size-4" />
        </Button>
      </span>
    </nav>
  );
}
