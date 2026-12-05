import { Outlet, useRouter } from '@tanstack/react-router';
import { ArrowLeft } from 'lucide-react';
import { AccountNav, accountMessages } from '../features/account';
import { useDocumentTitle } from '../shared/hooks/use-document-title';
import { useT } from '../shared/i18n';
import { SidebarProvider } from '../shared/ui';
import { SidebarFrame, SidebarLabel } from './components/sidebar-frame';
import { shellMessages } from './messages';

/** The frame of the personal account (`/account/…`): independent of any organization (F25 12.1). */
export function AccountShell() {
  const t = useT();
  const router = useRouter();
  useDocumentTitle(t(accountMessages.title));
  return (
    <SidebarProvider>
      <div className="flex h-screen flex-col">
        <a href="#main" className="sr-only focus:not-sr-only">
          {t(shellMessages.skipToContent)}
        </a>
        <div className="flex min-h-0 flex-1">
          <SidebarFrame
            top={
              <a
                href="/"
                onClick={(event) => {
                  event.preventDefault();
                  void router.navigate({ href: '/' });
                }}
                className="text-muted-fg hover:bg-subtle hover:text-fg flex h-8 items-center gap-2.5 rounded-md px-2 text-sm"
              >
                <ArrowLeft aria-hidden="true" className="size-4 shrink-0" strokeWidth={1.75} />
                <SidebarLabel>{t(accountMessages.back)}</SidebarLabel>
              </a>
            }
          >
            <AccountNav />
          </SidebarFrame>
          <main id="main" className="min-w-0 flex-1 overflow-y-auto">
            <Outlet />
          </main>
        </div>
      </div>
    </SidebarProvider>
  );
}
