import * as Dialog from '@radix-ui/react-dialog';
import { useQuery } from '@tanstack/react-query';
import { Command } from 'cmdk';
import { Search } from 'lucide-react';
import { useEffect, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import {
  composePalette,
  parseQuery,
  type PaletteEntry,
  type PaletteSection,
  type PaletteVisit,
} from '../../shared/command';
import { useT } from '../../shared/i18n';
import { useDebounced } from '../../shared/inputs/use-debounced';
import { Kbd } from '../../shared/ui';
import { commandMessages } from '../command-messages';
import { shellMessages } from '../messages';

/** Kept for the existing tests and callers: an entry is a `PaletteEntry` now. */
export type CommandEntry = PaletteEntry;

type CommandPaletteProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  recents: readonly PaletteEntry[];
  navigation: readonly PaletteEntry[];
  actions: readonly PaletteEntry[];
  /** Entity search (F22 `admin_search.query`, or a module's list search while F22 is absent). */
  searchEntities?: ((text: string) => Promise<readonly PaletteEntry[]>) | undefined;
  /** Where to continue a search that found nothing: links to the list pages. */
  searchIn?: (text: string) => readonly PaletteEntry[];
  /** Called when an entity result opens, to record it as a recent visit. */
  onVisit?: (visit: PaletteVisit) => void;
};

/** ⌘K / Ctrl+K opens the palette from anywhere (design README §5: Command, cmdk). */
export function useCommandShortcut(onOpen: () => void): void {
  // A key listener is outside React: subscribe with the component and drop it with it.
  useEffect(() => {
    const listener = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() === 'k' && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        onOpen();
      }
    };
    document.addEventListener('keydown', listener);
    return () => {
      document.removeEventListener('keydown', listener);
    };
  }, [onOpen]);
}

const ITEM_CLASS =
  'data-[selected=true]:bg-subtle flex min-h-8 cursor-pointer items-center gap-2 rounded-md px-2 py-1 text-sm';
const GROUP_CLASS =
  '[&_[cmdk-group-heading]]:text-muted-fg [&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:py-1 [&_[cmdk-group-heading]]:text-[11px] [&_[cmdk-group-heading]]:font-medium [&_[cmdk-group-heading]]:uppercase';

/**
 * The global palette (F25 12.12, §8.4): search everything, `>` for actions, `/` for pages. Ranking
 * and grouping are `composePalette`; Enter opens, ⌘/Ctrl+Enter opens in a new tab, Tab moves to the
 * next group.
 */
export function CommandPalette(props: CommandPaletteProps) {
  const t = useT();
  return (
    <Dialog.Root open={props.open} onOpenChange={props.onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-black/40" />
        <Dialog.Content
          aria-describedby={undefined}
          className="bg-bg border-border fixed top-[15%] left-1/2 z-50 w-[40rem] max-w-[calc(100vw-2rem)] -translate-x-1/2 overflow-hidden rounded-lg border shadow-xl"
        >
          <Dialog.Title className="sr-only">{t(shellMessages.commandPalette)}</Dialog.Title>
          <PaletteBody {...props} />
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function PaletteBody({
  onOpenChange,
  recents,
  navigation,
  actions,
  searchEntities,
  searchIn,
  onVisit,
}: CommandPaletteProps) {
  const t = useT();
  // The body mounts with the dialog, so every opening starts with an empty box.
  const [query, setQuery] = useState('');
  const [value, setValue] = useState('');
  const { mode, text } = parseQuery(query);
  const debounced = useDebounced(text, 150);
  const remote = useQuery({
    queryKey: ['palette-search', debounced],
    queryFn: () => searchEntities?.(debounced) ?? Promise.resolve([]),
    enabled: searchEntities !== undefined && mode === 'search' && debounced.length >= 2,
    retry: false,
    staleTime: 30_000,
  });
  const entities = mode === 'search' && text.length >= 2 ? (remote.data ?? []) : [];

  const composed = composePalette(query, {
    recents,
    entities,
    navigation,
    actions,
    headings: {
      recent: t(commandMessages.recent),
      navigation: t(commandMessages.pages),
      action: t(commandMessages.actions),
      suggested: t(commandMessages.suggested),
    },
  });
  const nothing = composed.length === 0 && text !== '' && mode === 'search';
  const fallback = nothing ? (searchIn?.(text) ?? []) : [];
  const sections: PaletteSection[] = fallback.length
    ? [
        {
          key: 'search_in',
          heading: t(commandMessages.noResults, { query: text }),
          entries: fallback,
        },
      ]
    : composed;
  const flat = sections.flatMap((section) => section.entries);

  function choose(entry: PaletteEntry) {
    onOpenChange(false);
    if (entry.visit) onVisit?.(entry.visit);
    entry.run();
  }

  function onKeyDown(event: ReactKeyboardEvent) {
    const current = flat.find((entry) => entry.id === value);
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      if (current?.href) {
        window.open(current.href, '_blank', 'noopener');
        onOpenChange(false);
      }
    } else if (event.key === 'Tab' && sections.length > 0) {
      event.preventDefault();
      const at = sections.findIndex((section) =>
        section.entries.some((entry) => entry.id === value),
      );
      const step = event.shiftKey ? -1 : 1;
      const next = sections[(at + step + sections.length) % sections.length];
      const first = next?.entries[0];
      if (first) setValue(first.id);
    }
  }

  return (
    <Command
      label={t(shellMessages.commandPalette)}
      shouldFilter={false}
      value={value}
      onValueChange={setValue}
      onKeyDown={onKeyDown}
    >
      <div className="border-border flex items-center gap-2 border-b px-3">
        <Search aria-hidden="true" className="text-muted-fg size-4" />
        <Command.Input
          value={query}
          onValueChange={setQuery}
          placeholder={t(commandMessages.placeholder)}
          className="h-11 flex-1 bg-transparent text-sm outline-none"
        />
      </div>
      <Command.List className="max-h-96 overflow-y-auto p-1">
        {nothing && fallback.length === 0 ? (
          <div role="status" className="text-muted-fg px-3 py-6 text-center text-sm">
            {t(commandMessages.noResults, { query: text })}
          </div>
        ) : null}
        {sections.map((section) => (
          <Command.Group key={section.key} heading={section.heading} className={GROUP_CLASS}>
            {section.entries.map((entry) => (
              <Command.Item
                key={entry.id}
                value={entry.id}
                onSelect={() => {
                  choose(entry);
                }}
                className={ITEM_CLASS}
              >
                <span className="flex-1 truncate">{entry.label}</span>
                {entry.subtitle ? (
                  <span className="text-muted-fg truncate text-xs">{entry.subtitle}</span>
                ) : null}
                {entry.hint ? <Kbd>{entry.hint}</Kbd> : null}
              </Command.Item>
            ))}
          </Command.Group>
        ))}
      </Command.List>
      <div className="border-border text-muted-fg flex items-center justify-between gap-3 border-t px-3 py-1.5 text-xs">
        <span>{t(commandMessages.modeHint, { actions: '>', pages: '/' })}</span>
        <span>
          {t(commandMessages.footerKeys, {
            open: t(commandMessages.keyOpen),
            newTab: '⌘↵',
            cycle: t(commandMessages.keyCycle),
          })}
        </span>
      </div>
    </Command>
  );
}
