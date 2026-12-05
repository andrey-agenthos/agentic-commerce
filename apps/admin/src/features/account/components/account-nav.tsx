import { useLocation, useRouter } from '@tanstack/react-router';
import { Bell, Building2, KeyRound, Palette, ShieldCheck, Timer, User } from 'lucide-react';
import { useT } from '../../../shared/i18n';
import { cn, useSidebar } from '../../../shared/ui';
import { accountMessages } from '../messages';

export const ACCOUNT_SECTIONS = [
  { key: 'profile', path: '/account/profile', icon: User },
  { key: 'security', path: '/account/security', icon: ShieldCheck },
  { key: 'sessions', path: '/account/sessions', icon: Timer },
  { key: 'tokens', path: '/account/tokens', icon: KeyRound },
  { key: 'notifications', path: '/account/notifications', icon: Bell },
  { key: 'organizations', path: '/account/organizations', icon: Building2 },
  { key: 'appearance', path: '/account/appearance', icon: Palette },
] as const;

/** The sections of the personal account, in the sidebar (F25 12.1). */
export function AccountNav() {
  const t = useT();
  const router = useRouter();
  const { pathname } = useLocation();
  const { collapsed } = useSidebar();
  return (
    <nav aria-label={t(accountMessages.navLabel)} className="min-h-0 flex-1 overflow-y-auto px-2">
      <ul className="flex flex-col gap-px">
        {ACCOUNT_SECTIONS.map(({ key, path, icon: Icon }) => {
          const label = t(accountMessages.sections[key]);
          return (
            <li key={key}>
              <a
                href={path}
                aria-current={pathname === path ? 'page' : undefined}
                title={collapsed ? label : undefined}
                onClick={(event) => {
                  if (event.defaultPrevented || event.button !== 0) return;
                  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                  event.preventDefault();
                  void router.navigate({ href: path });
                }}
                className={cn(
                  'text-muted-fg hover:bg-subtle hover:text-fg aria-[current=page]:bg-bg aria-[current=page]:text-fg flex h-8 items-center gap-2.5 rounded-md px-2 text-sm aria-[current=page]:font-medium',
                  collapsed && 'justify-center',
                )}
              >
                <Icon aria-hidden="true" className="size-4 shrink-0" strokeWidth={1.75} />
                <span className={cn('flex-1 truncate', collapsed && 'sr-only')}>{label}</span>
              </a>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
