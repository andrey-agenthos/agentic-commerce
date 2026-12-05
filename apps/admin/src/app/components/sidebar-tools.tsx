import { Bell, Search } from 'lucide-react';
import { useT } from '../../shared/i18n';
import { KEY_PALETTE, Kbd, Popover, cn, useSidebar } from '../../shared/ui';
import { shellMessages } from '../messages';

const toolClass =
  'text-muted-fg hover:bg-subtle hover:text-fg flex h-8 items-center gap-2.5 rounded-md px-2 text-sm';

/** Notifications and the ⌘K search entry under the store switcher. */
export function SidebarTools({ onSearch }: { onSearch: () => void }) {
  const t = useT();
  const { collapsed } = useSidebar();
  return (
    <>
      <Popover
        align="start"
        trigger={
          <button
            type="button"
            className={cn(toolClass, collapsed && 'justify-center')}
            aria-label={t(shellMessages.notifications)}
          >
            <Bell aria-hidden="true" className="size-4" strokeWidth={1.75} />
            {collapsed ? null : (
              <span className="flex-1 text-left">{t(shellMessages.notifications)}</span>
            )}
          </button>
        }
      >
        <p className="text-muted-fg py-4 text-center text-sm">{t(shellMessages.noNotifications)}</p>
      </Popover>
      <button
        type="button"
        className={cn(toolClass, collapsed && 'justify-center')}
        aria-label={t(shellMessages.searchEntry)}
        onClick={onSearch}
      >
        <Search aria-hidden="true" className="size-4" strokeWidth={1.75} />
        {collapsed ? null : (
          <>
            <span className="flex-1 text-left">{t(shellMessages.searchEntry)}</span>
            <Kbd>{KEY_PALETTE}</Kbd>
          </>
        )}
      </button>
    </>
  );
}

/** The signed-in user at the bottom of the sidebar. */
export function SidebarUser({ name }: { name: string }) {
  const t = useT();
  const { collapsed } = useSidebar();
  return (
    <div
      className="flex h-8 items-center gap-2.5 px-1"
      title={t(shellMessages.signedInAs, { name })}
    >
      <span
        aria-hidden="true"
        className="bg-bg border-border-strong flex size-6 shrink-0 items-center justify-center rounded-full border text-xs font-medium"
      >
        {name.slice(0, 1).toUpperCase()}
      </span>
      {collapsed ? (
        <span className="sr-only">{name}</span>
      ) : (
        <span className="truncate text-sm">{name}</span>
      )}
    </div>
  );
}
