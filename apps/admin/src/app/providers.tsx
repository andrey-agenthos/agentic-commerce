import { QueryClientProvider, type QueryClient } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { useThemeClass } from '../shared/hooks/use-theme-class';
import { I18nProvider, type I18nRuntime } from '../shared/i18n';
import { ToastProvider, TooltipProvider } from '../shared/ui';
import { LoadFailureNotice } from './components/load-failure-notice';

type ProvidersProps = { queryClient: QueryClient; i18n?: I18nRuntime; children: ReactNode };

/** Root providers: server-state cache, UI language, colour scheme (05 §3 `app/`). */
export function Providers({ queryClient, i18n, children }: ProvidersProps) {
  useThemeClass();
  return (
    <QueryClientProvider client={queryClient}>
      <I18nProvider {...(i18n ? { runtime: i18n } : {})}>
        <TooltipProvider>
          <ToastProvider>
            {children}
            <LoadFailureNotice />
          </ToastProvider>
        </TooltipProvider>
      </I18nProvider>
    </QueryClientProvider>
  );
}
