import { QueryClientProvider, type QueryClient } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { useThemeClass } from '../shared/hooks/use-theme-class';
import { I18nProvider } from '../shared/i18n';

type ProvidersProps = { queryClient: QueryClient; children: ReactNode };

/** Root providers: server-state cache, UI language, colour scheme (05 §3 `app/`). */
export function Providers({ queryClient, children }: ProvidersProps) {
  useThemeClass();
  return (
    <QueryClientProvider client={queryClient}>
      <I18nProvider>{children}</I18nProvider>
    </QueryClientProvider>
  );
}
