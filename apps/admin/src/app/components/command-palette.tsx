import * as Dialog from '@radix-ui/react-dialog';
import { Command } from 'cmdk';
import { Search } from 'lucide-react';
import { useEffect, type ReactNode } from 'react';
import { useT } from '../../shared/i18n';
import { uiMessages } from '../../shared/ui';
import { shellMessages } from '../messages';

export type CommandEntry = { id: string; label: string; group: string; run: () => void };

type CommandPaletteProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  entries: readonly CommandEntry[];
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

/** The global search: jump to any page the user may open. */
export function CommandPalette({ open, onOpenChange, entries }: CommandPaletteProps) {
  const t = useT();
  const groups = [...new Set(entries.map((entry) => entry.group))];
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-black/40" />
        <Dialog.Content
          aria-describedby={undefined}
          className="bg-bg border-border fixed top-[18%] left-1/2 z-50 w-[34rem] max-w-[calc(100vw-2rem)] -translate-x-1/2 overflow-hidden rounded-lg border shadow-xl"
        >
          <Dialog.Title className="sr-only">{t(shellMessages.commandPalette)}</Dialog.Title>
          <Command label={t(shellMessages.commandPalette)}>
            <div className="border-border flex items-center gap-2 border-b px-3">
              <Search aria-hidden="true" className="text-muted-fg size-4" />
              <Command.Input
                placeholder={t(shellMessages.commandPlaceholder)}
                className="h-11 flex-1 bg-transparent text-sm outline-none"
              />
            </div>
            <Command.List className="max-h-80 overflow-y-auto p-1">
              <Command.Empty className="text-muted-fg px-3 py-6 text-center text-sm">
                {t(uiMessages.noResults)}
              </Command.Empty>
              {groups.map((group) => (
                <Command.Group
                  key={group}
                  heading={group}
                  className="[&_[cmdk-group-heading]]:text-muted-fg [&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:py-1 [&_[cmdk-group-heading]]:text-[11px] [&_[cmdk-group-heading]]:font-medium [&_[cmdk-group-heading]]:uppercase"
                >
                  {entries
                    .filter((entry) => entry.group === group)
                    .map((entry): ReactNode => (
                      <Command.Item
                        key={entry.id}
                        value={`${entry.group} ${entry.label}`}
                        onSelect={() => {
                          onOpenChange(false);
                          entry.run();
                        }}
                        className="data-[selected=true]:bg-subtle flex h-8 cursor-pointer items-center rounded-md px-2 text-sm"
                      >
                        {entry.label}
                      </Command.Item>
                    ))}
                </Command.Group>
              ))}
            </Command.List>
          </Command>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
