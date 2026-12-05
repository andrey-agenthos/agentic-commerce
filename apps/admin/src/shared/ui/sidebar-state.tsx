import { PanelLeft } from 'lucide-react';
import { createContext, useContext, useState, type ReactNode } from 'react';
import { useT } from '../i18n';
import { Button } from './button';
import { uiMessages } from './messages';

type SidebarState = { collapsed: boolean; toggle: () => void };

const SidebarContext = createContext<SidebarState>({ collapsed: false, toggle: () => undefined });

/** Whether the sidebar is the full 240 px column or the 56 px icon rail. Page headers carry the toggle. */
export function SidebarProvider({ children }: { children: ReactNode }) {
  const [collapsed, setCollapsed] = useState(false);
  return (
    <SidebarContext.Provider
      value={{
        collapsed,
        toggle: () => {
          setCollapsed(!collapsed);
        },
      }}
    >
      {children}
    </SidebarContext.Provider>
  );
}

export function useSidebar(): SidebarState {
  return useContext(SidebarContext);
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
