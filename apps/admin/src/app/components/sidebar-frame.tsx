import type { ReactNode } from 'react';
import { cn, useSidebar } from '../../shared/ui';

type SidebarFrameProps = {
  /** The switcher block at the top. */
  top: ReactNode;
  /** Notifications and the ⌘K search entry under it. */
  tools?: ReactNode;
  /** The navigation. */
  children: ReactNode;
  /** The user, at the bottom. */
  bottom?: ReactNode;
};

/**
 * The near-black sidebar of the design (`.sb-dark`, README §2): 240 px, or the 56 px icon rail.
 * It redefines the surface variables locally, so everything inside reads as dark whatever the theme.
 */
export function SidebarFrame({ top, tools, children, bottom }: SidebarFrameProps) {
  const { collapsed } = useSidebar();
  return (
    <aside
      data-collapsed={collapsed ? 'true' : undefined}
      className={cn(
        'sb-dark bg-panel text-fg border-border flex h-full shrink-0 flex-col border-r',
        collapsed ? 'w-14' : 'w-60',
      )}
    >
      <div className="flex flex-col gap-1 p-2 pt-3">{top}</div>
      {tools ? <div className="flex flex-col gap-1 px-2 pb-3">{tools}</div> : null}
      {children}
      {bottom ? <div className="border-border border-t p-2">{bottom}</div> : null}
    </aside>
  );
}

/** A sidebar label that gives way to the icon in the rail but stays readable to screen readers. */
export function SidebarLabel({ children }: { children: ReactNode }) {
  const { collapsed } = useSidebar();
  return <span className={cn('flex-1 truncate', collapsed && 'sr-only')}>{children}</span>;
}
