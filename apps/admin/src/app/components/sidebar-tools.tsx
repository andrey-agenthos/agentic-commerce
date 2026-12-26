import { ApiRequestError } from '@commerce/api-client';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useRouter } from '@tanstack/react-router';
import {
  Bell,
  Check,
  ChevronsUpDown,
  LogOut,
  Monitor,
  Moon,
  Search,
  Settings,
  Sun,
} from 'lucide-react';
import { signOutMutation } from '../../features/auth';
import { useThemePreference } from '../../shared/hooks/use-theme-preference';
import { useT } from '../../shared/i18n';
import { KEY_PALETTE, Kbd, Popover, cn, useFailureToast, useSidebar } from '../../shared/ui';
import { shellMessages } from '../messages';
import { Menu, MenuItem, MenuLabel, MenuSeparator } from './menu';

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

/** The signed-in user at the bottom of the sidebar; opens the account menu. */
export function SidebarUser({ name }: { name: string }) {
  const t = useT();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { collapsed } = useSidebar();
  const [theme, setTheme] = useThemePreference();
  const failed = useFailureToast();
  const signOut = useMutation(signOutMutation(router.options.context.api));

  const themes = [
    { value: 'system', label: shellMessages.themeSystem, Icon: Monitor },
    { value: 'light', label: shellMessages.themeLight, Icon: Sun },
    { value: 'dark', label: shellMessages.themeDark, Icon: Moon },
  ] as const;

  return (
    <Menu
      label={t(shellMessages.userMenu)}
      side="top"
      className={cn('text-fg h-8 w-full gap-2.5 px-1 font-normal', collapsed && 'justify-center')}
      trigger={
        <>
          <span
            aria-hidden="true"
            className="bg-bg border-border-strong flex size-6 shrink-0 items-center justify-center rounded-full border text-xs font-medium"
          >
            {name.slice(0, 1).toUpperCase()}
          </span>
          {collapsed ? (
            <span className="sr-only">{name}</span>
          ) : (
            <>
              <span className="flex-1 truncate text-left">{name}</span>
              <ChevronsUpDown aria-hidden="true" className="text-muted-fg size-4 shrink-0" />
            </>
          )}
        </>
      }
    >
      <MenuLabel>{t(shellMessages.signedInAs, { name })}</MenuLabel>
      <MenuItem
        onSelect={() => {
          void router.navigate({ to: '/account/profile' });
        }}
      >
        <span className="flex items-center gap-2">
          <Settings aria-hidden="true" className="size-4" strokeWidth={1.75} />
          {t(shellMessages.accountSettings)}
        </span>
      </MenuItem>
      <MenuSeparator />
      <MenuLabel>{t(shellMessages.theme)}</MenuLabel>
      {themes.map(({ value, label, Icon }) => (
        <MenuItem
          key={value}
          onSelect={() => {
            setTheme(value);
          }}
        >
          <span
            className="flex items-center gap-2"
            aria-current={theme === value ? 'true' : undefined}
          >
            <Icon aria-hidden="true" className="size-4" strokeWidth={1.75} />
            {t(label)}
          </span>
          {theme === value ? <Check aria-hidden="true" className="size-4" /> : null}
        </MenuItem>
      ))}
      <MenuSeparator />
      <MenuItem
        disabled={signOut.isPending}
        onSelect={() => {
          signOut.mutate(undefined, {
            onSettled: (_, error) => {
              // An ended session (401) is signed out too; after any other failure it still runs.
              if (error && !(error instanceof ApiRequestError && error.status === 401)) {
                failed(error);
                return;
              }
              queryClient.clear();
              void router.navigate({ to: '/sign-in', search: {} });
            },
          });
        }}
      >
        <span className="flex items-center gap-2">
          <LogOut aria-hidden="true" className="size-4" strokeWidth={1.75} />
          {t(shellMessages.signOut)}
        </span>
      </MenuItem>
    </Menu>
  );
}
