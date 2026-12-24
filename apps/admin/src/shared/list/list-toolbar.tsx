import { Search, X } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useT } from '../i18n';
import { Input, KEY_SEARCH, Kbd } from '../ui';
import type { AnyListDefinition } from './definition';
import { DisplayMenu } from './display-menu';
import { AddFilter, FilterChipView } from './filter-builder';
import type { FilterChip, ListState } from './list-state';
import type { Density } from './list-table';
import { listMessages } from './messages';

const SEARCH_DEBOUNCE_MS = 300;

function SearchBox({ value, onCommit }: { value: string; onCommit: (value: string) => void }) {
  const t = useT();
  const [draft, setDraft] = useState(value);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const field = useRef<HTMLInputElement>(null);
  // A timer and a key listener are outside React: stop them with the component.
  useEffect(
    () => () => {
      clearTimeout(timer.current);
    },
    [],
  );
  // `/` focuses the search from anywhere outside a text field (design README §2).
  useEffect(() => {
    const listener = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const typing =
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement ||
        target?.isContentEditable === true;
      if (event.key !== '/' || typing || event.metaKey || event.ctrlKey || event.altKey) return;
      event.preventDefault();
      field.current?.focus();
    };
    document.addEventListener('keydown', listener);
    return () => {
      document.removeEventListener('keydown', listener);
    };
  }, []);
  return (
    <div className="relative w-64">
      <Search
        aria-hidden="true"
        className="text-muted-fg pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2"
      />
      <Input
        ref={field}
        type="search"
        aria-label={t(listMessages.search)}
        placeholder={t(listMessages.searchPlaceholder)}
        value={draft}
        className="peer h-7 pr-7 pl-8 [&::-webkit-search-cancel-button]:appearance-none"
        onChange={(event) => {
          const next = event.target.value;
          setDraft(next);
          clearTimeout(timer.current);
          timer.current = setTimeout(() => {
            onCommit(next);
          }, SEARCH_DEBOUNCE_MS);
        }}
      />
      {draft === '' ? (
        <span className="pointer-events-none absolute top-1/2 right-2 -translate-y-1/2 peer-focus:hidden">
          <Kbd>{KEY_SEARCH}</Kbd>
        </span>
      ) : null}
    </div>
  );
}

type ListToolbarProps = {
  definition: AnyListDefinition;
  state: ListState;
  /** The channel code shown on the chip; null when the list has no channel filter. */
  channelLabel: string | null;
  /** A channel-restricted user cannot clear the channel (BR-F25-04). */
  channelLocked: boolean;
  visibleColumns: readonly string[];
  density: Density;
  searchKey: number;
  onSearch: (q: string) => void;
  onChips: (chips: FilterChip[]) => void;
  onClearChannel: () => void;
  onClearAll: () => void;
  onColumns: (columns: string[]) => void;
  onDensity: (density: Density) => void;
  /** The saved-views menu and its save button (F25.5), placed before Display. */
  views?: ReactNode;
  /** The status tabs, when the header row holds the tabs of an area. */
  statusTabs?: ReactNode;
};

/**
 * Row 2 of the list page (design README §2): search (`/`), the chips of the applied filters,
 * "+ Filter", the saved views and Display (columns and density). Chips appear only for applied filters.
 */
export function ListToolbar({
  definition,
  state,
  channelLabel,
  channelLocked,
  visibleColumns,
  density,
  searchKey,
  onSearch,
  onChips,
  onClearChannel,
  onClearAll,
  onColumns,
  onDensity,
  views,
  statusTabs,
}: ListToolbarProps) {
  const t = useT();
  const active = state.chips.length > 0 || state.q !== '' || (!!state.channel && !channelLocked);
  return (
    <div className="bg-bg border-border flex shrink-0 flex-wrap items-center gap-2 border-b px-4 py-2">
      {statusTabs}
      <SearchBox key={searchKey} value={state.q} onCommit={onSearch} />
      <ul aria-label={t(listMessages.activeFilters)} className="flex flex-wrap items-center gap-2">
        {state.chips.map((chip, index) => (
          <FilterChipView
            key={`${chip.field}:${chip.op}:${JSON.stringify(chip.value)}`}
            chip={chip}
            fields={definition.filterFields}
            onChange={(next) => {
              onChips(state.chips.map((item, at) => (at === index ? next : item)));
            }}
            onRemove={() => {
              onChips(state.chips.filter((_, at) => at !== index));
            }}
          />
        ))}
        {channelLabel ? (
          <li className="border-accent/40 text-accent-fg flex h-7 items-center rounded-full border bg-[color-mix(in_oklab,var(--accent)_10%,var(--bg))] pl-2.5 text-xs font-medium">
            {t(listMessages.channelChip, { channel: channelLabel })}
            {channelLocked ? (
              <span className="pr-2.5" />
            ) : (
              <button
                type="button"
                aria-label={t(listMessages.removeFilter, {
                  filter: t(listMessages.channelChip, { channel: channelLabel }),
                })}
                className="hover:bg-accent/15 rounded-full px-1.5 py-1"
                onClick={onClearChannel}
              >
                <X aria-hidden="true" className="size-3" />
              </button>
            )}
          </li>
        ) : null}
      </ul>
      <AddFilter
        fields={definition.filterFields}
        onApply={(chip) => {
          onChips([...state.chips, chip]);
        }}
      />
      {active ? (
        <button
          type="button"
          className="text-muted-fg hover:text-fg text-xs underline"
          onClick={onClearAll}
        >
          {t(listMessages.clearAll)}
        </button>
      ) : null}
      <span className="ml-auto flex items-center gap-2">
        {views}
        <DisplayMenu
          definition={definition}
          visibleColumns={visibleColumns}
          density={density}
          onColumns={onColumns}
          onDensity={onDensity}
        />
      </span>
    </div>
  );
}
