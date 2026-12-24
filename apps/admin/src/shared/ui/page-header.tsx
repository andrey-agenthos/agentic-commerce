import { createContext, useContext, type ReactNode } from 'react';
import { Breadcrumbs, type Crumb } from './breadcrumbs';
import { SidebarToggle } from './sidebar-state';

type Slots = {
  /** The pages above the current one that the shell knows (Settings and the page under it). */
  crumbs: readonly Crumb[];
  /** After the title: the pages that share a sidebar item. */
  tabs: ReactNode;
};

const SlotsContext = createContext<Slots>({ crumbs: [], tabs: null });

/** What the shell adds to the header of the current page (F25 12.2); pages do not know about it. */
export const PageHeaderSlots = SlotsContext.Provider;

/** The pages above the current one, for headers that draw their own path. */
export function usePageCrumbs(): readonly Crumb[] {
  return useContext(SlotsContext).crumbs;
}

/** Whether the shell shows the tabs of an area here; a list then keeps its status tabs in row 2. */
export function useHasAreaTabs(): boolean {
  return useContext(SlotsContext).tabs !== null;
}

type PageHeaderProps = {
  title: string;
  /** Records between the shell's breadcrumbs and this page (the zone of a shipping method). */
  crumbs?: readonly Crumb[];
  /** How many records the page lists. */
  count?: ReactNode;
  /** Tabs of the page itself (its sections, status tabs). */
  children?: ReactNode;
  /** At the far end: Import, Export, the primary action. */
  actions?: ReactNode;
};

/**
 * Row 1 of every page: sidebar toggle, breadcrumbs on pages under Settings, title (16/600), count,
 * then tabs and actions. A vertical line stands before each group of tabs. The row stays at the top
 * while the page scrolls.
 */
export function PageHeader({ title, crumbs = [], count, children, actions }: PageHeaderProps) {
  const slots = useContext(SlotsContext);
  const path = [...slots.crumbs, ...crumbs];
  return (
    <header className="bg-bg border-border [&>:has(>[role=tablist])]:border-border sticky top-0 z-30 flex min-h-12 shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b px-4 py-1 [&>:has(>[role=tablist])]:max-w-full [&>:has(>[role=tablist])]:border-l [&>:has(>[role=tablist])]:pl-3">
      <SidebarToggle />
      <div className="flex min-w-0 flex-wrap items-center gap-x-1.5">
        {path.length === 0 ? null : <Breadcrumbs crumbs={path} />}
        <h1 className="text-base font-semibold">{title}</h1>
        {count ? <span className="num text-muted-fg ml-1.5">{count}</span> : null}
      </div>
      {slots.tabs}
      {children}
      {actions ? (
        <div className="ml-auto flex max-w-full flex-wrap items-center justify-end gap-2">
          {actions}
        </div>
      ) : null}
    </header>
  );
}
