import { createContext, useContext, type ReactNode } from 'react';
import { SidebarToggle } from './sidebar-state';

type Slots = {
  /** Right after the title: tabs of the pages that share a sidebar item. */
  start: ReactNode;
  /** Before the page's own actions. */
  actions: ReactNode;
};

const SlotsContext = createContext<Slots>({ start: null, actions: null });

/** What the shell adds to the header of the current page (F25 12.2); pages do not know about it. */
export const PageHeaderSlots = SlotsContext.Provider;

type PageHeaderProps = {
  title: string;
  /** Next to the title: the count, status tabs. */
  children?: ReactNode;
  /** At the far end: Import, Export, the primary action. */
  actions?: ReactNode;
};

/** Row 1 of every page: sidebar toggle, title (16/600), then tabs and actions. No breadcrumb row. */
export function PageHeader({ title, children, actions }: PageHeaderProps) {
  const slots = useContext(SlotsContext);
  return (
    <header className="bg-bg border-border flex min-h-12 shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b px-4 py-1">
      <SidebarToggle />
      <h1 className="text-base font-semibold">{title}</h1>
      {slots.start}
      {children}
      {actions || slots.actions ? (
        <div className="ml-auto flex max-w-full flex-wrap items-center justify-end gap-2">
          {slots.actions}
          {actions}
        </div>
      ) : null}
    </header>
  );
}
