import { PanelLeft } from 'lucide-react';
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { useT } from '../i18n';
import { Button } from './button';
import { uiMessages } from './messages';

type SidebarState = {
  collapsed: boolean;
  toggle: () => void;
  /** What a page asks for while it is open; null hands the choice back. */
  override: (collapsed: boolean | null) => void;
};

const SidebarContext = createContext<SidebarState>({
  collapsed: false,
  toggle: () => undefined,
  override: () => undefined,
});

/** Whether the sidebar is the full 240 px column or the 56 px icon rail. Page headers carry the toggle. */
export function SidebarProvider({ children }: { children: ReactNode }) {
  const [chosen, setChosen] = useState(false);
  const [page, setPage] = useState<boolean | null>(null);
  return (
    <SidebarContext.Provider
      value={{
        collapsed: page ?? chosen,
        // While a page decides, the button changes its choice; what was chosen before stays.
        toggle: () => {
          if (page === null) setChosen(!chosen);
          else setPage(!page);
        },
        override: setPage,
      }}
    >
      {children}
    </SidebarContext.Provider>
  );
}

export function useSidebar(): SidebarState {
  return useContext(SidebarContext);
}

/** The icon rail while the calling page is open (an editor that needs the width). */
export function useCollapsedSidebar(): void {
  const { override } = useSidebar();
  useEffect(() => {
    override(true);
    return () => {
      override(null);
    };
  }, [override]);
}

/** The sidebar toggle at the start of every page header (row 1 of the design). */
export function SidebarToggle() {
  const t = useT();
  const { collapsed, toggle } = useSidebar();
  return (
    <Button
      variant="ghost"
      size="icon"
      className="text-muted-fg -ml-1.5"
      aria-label={t(uiMessages.toggleSidebar)}
      aria-pressed={collapsed}
      onClick={toggle}
    >
      <PanelLeft aria-hidden="true" className="size-4" />
    </Button>
  );
}
