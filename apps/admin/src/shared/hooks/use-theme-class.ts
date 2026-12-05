import { useEffect } from 'react';
import { useColorScheme } from './use-color-scheme';

/** Puts the token scheme class (`t-light` / `t-dark`) on <html> (F25 12.19; `ui.theme` joins in F25.5). */
export function useThemeClass(): void {
  const scheme = useColorScheme();
  useEffect(() => {
    const root = document.documentElement;
    root.classList.remove('t-light', 't-dark');
    root.classList.add(scheme === 'dark' ? 't-dark' : 't-light');
    root.style.colorScheme = scheme;
  }, [scheme]);
}
