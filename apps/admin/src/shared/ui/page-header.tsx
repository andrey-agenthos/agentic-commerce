import type { ReactNode } from 'react';
import { SidebarToggle } from './sidebar-state';

type PageHeaderProps = {
  title: string;
  /** Next to the title: the count, status tabs. */
  children?: ReactNode;
  /** At the far end: Import, Export, the primary action. */
  actions?: ReactNode;
};

/** Row 1 of every page: sidebar toggle, title (16/600), then tabs and actions. No breadcrumb row. */
export function PageHeader({ title, children, actions }: PageHeaderProps) {
  return (
    <header className="bg-bg border-border flex min-h-12 shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b px-4 py-1">
      <SidebarToggle />
      <h1 className="text-base font-semibold">{title}</h1>
      {children}
      {actions ? (
        <div className="ml-auto flex max-w-full flex-wrap items-center justify-end gap-2">
          {actions}
        </div>
      ) : null}
    </header>
  );
}
