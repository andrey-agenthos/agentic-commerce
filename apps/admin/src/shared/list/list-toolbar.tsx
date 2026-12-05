import { useEffect, useRef, useState } from 'react';
import { useT } from '../i18n';
import { ColumnChooser } from './column-chooser';
import type { ListColumn, AnyListDefinition } from './definition';
import { AddFilter, FilterChipView } from './filter-builder';
import type { FilterChip, ListState } from './list-state';
import { GLYPH_CLOSE } from './glyphs';
import { listMessages } from './messages';
import type { Density } from './list-table';

const SEARCH_DEBOUNCE_MS = 300;
const buttonClass = 'border-border rounded border px-3 py-1.5 text-sm';

function SearchBox({ value, onCommit }: { value: string; onCommit: (value: string) => void }) {
  const t = useT();
  const [draft, setDraft] = useState(value);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // A timer is outside React: stop it with the component.
  useEffect(
    () => () => {
      clearTimeout(timer.current);
    },
    [],
  );
  return (
    <input
      type="search"
      aria-label={t(listMessages.search)}
      placeholder={t(listMessages.searchPlaceholder)}
      value={draft}
      className="border-border bg-panel w-64 rounded border px-2 py-1.5 text-sm"
      onChange={(event) => {
        const next = event.target.value;
        setDraft(next);
        clearTimeout(timer.current);
        timer.current = setTimeout(() => {
          onCommit(next);
        }, SEARCH_DEBOUNCE_MS);
      }}
    />
  );
}

type ListToolbarProps = {
  definition: AnyListDefinition;
  state: ListState;
  /** The channel code shown on the chip; null when the list has no channel filter. */
  channelLabel: string | null;
  /** A channel-restricted user cannot clear the channel (BR-F25-04). */
  channelLocked: boolean;
  sortFields: readonly ListColumn[];
  effectiveSort: readonly { field: string; direction: 'asc' | 'desc' }[];
  visibleColumns: readonly string[];
  density: Density;
  searchKey: number;
  onSearch: (q: string) => void;
  onChips: (chips: FilterChip[]) => void;
  onClearChannel: () => void;
  onClearAll: () => void;
  onSortChange: (field: string | null, direction: 'asc' | 'desc') => void;
  onColumns: (columns: string[]) => void;
  onDensity: (density: Density) => void;
  onRefresh: () => void;
};

/** Search, filter builder with chips, column chooser, density, sort menu, refresh (12.5). */
export function ListToolbar({
  definition,
  state,
  channelLabel,
  channelLocked,
  sortFields,
  effectiveSort,
  visibleColumns,
  density,
  searchKey,
  onSearch,
  onChips,
  onClearChannel,
  onClearAll,
  onSortChange,
  onColumns,
  onDensity,
  onRefresh,
}: ListToolbarProps) {
  const t = useT();
  const active = state.chips.length > 0 || state.q !== '' || (!!state.channel && !channelLocked);
  const current = effectiveSort[0];
  return (
    <div className="flex flex-col gap-2 px-4 py-2">
      <div className="flex flex-wrap items-center gap-2">
        <SearchBox key={searchKey} value={state.q} onCommit={onSearch} />
        <AddFilter
          fields={definition.filterFields}
          onApply={(chip) => {
            onChips([...state.chips, chip]);
          }}
        />
        <span className="ml-auto flex flex-wrap items-center gap-2">
          <label className="flex items-center gap-1 text-sm">
            <span className="sr-only">{t(listMessages.sortBy)}</span>
            <select
              className="border-border bg-panel rounded border px-2 py-1.5"
              aria-label={t(listMessages.sortBy)}
              value={state.sort[0]?.field ?? ''}
              onChange={(event) => {
                onSortChange(
                  event.target.value === '' ? null : event.target.value,
                  current?.direction ?? 'asc',
                );
              }}
            >
              <option value="">{t(listMessages.defaultSort)}</option>
              {sortFields.map((column) => (
                <option key={column.key} value={column.key}>
                  {column.labelText ?? t(column.label)}
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            className={buttonClass}
            aria-label={t(listMessages.sortDirection)}
            disabled={state.sort.length === 0}
            onClick={() => {
              if (current)
                onSortChange(current.field, current.direction === 'asc' ? 'desc' : 'asc');
            }}
          >
            {t(current?.direction === 'desc' ? listMessages.descending : listMessages.ascending)}
          </button>
          <ColumnChooser definition={definition} visible={visibleColumns} onChange={onColumns} />
          <label className="flex items-center gap-1 text-sm">
            <span className="sr-only">{t(listMessages.density)}</span>
            <select
              className="border-border bg-panel rounded border px-2 py-1.5"
              aria-label={t(listMessages.density)}
              value={density}
              onChange={(event) => {
                onDensity(event.target.value as Density);
              }}
            >
              <option value="comfortable">{t(listMessages.densityComfortable)}</option>
              <option value="compact">{t(listMessages.densityCompact)}</option>
            </select>
          </label>
          <button type="button" className={buttonClass} onClick={onRefresh}>
            {t(listMessages.refresh)}
          </button>
        </span>
      </div>
      {active || channelLabel ? (
        <ul
          aria-label={t(listMessages.activeFilters)}
          className="flex flex-wrap items-center gap-2"
        >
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
            <li className="bg-subtle flex items-center rounded-full py-1 pl-3 text-sm">
              {t(listMessages.channelChip, { channel: channelLabel })}
              {channelLocked ? (
                <span className="pr-3" />
              ) : (
                <button
                  type="button"
                  aria-label={t(listMessages.removeFilter, {
                    filter: t(listMessages.channelChip, { channel: channelLabel }),
                  })}
                  className="hover:bg-border ml-1 rounded-full px-2"
                  onClick={onClearChannel}
                >
                  {GLYPH_CLOSE}
                </button>
              )}
            </li>
          ) : null}
          {active ? (
            <li>
              <button
                type="button"
                className="text-muted-fg text-sm underline"
                onClick={onClearAll}
              >
                {t(listMessages.clearAll)}
              </button>
            </li>
          ) : null}
        </ul>
      ) : null}
    </div>
  );
}
