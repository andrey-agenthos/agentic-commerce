import { useEffect } from 'react';
import { useColorScheme } from './use-color-scheme';
import { useThemePreference } from './use-theme-preference';

/** Puts the token scheme class (`t-light` / `t-dark`) on <html> (F25 12.19) from the chosen theme, or the system scheme. */
export function useThemeClass(): void {
  const system = useColorScheme();
  const [preference] = useThemePreference();
  const scheme = preference === 'system' ? system : preference;
  useEffect(() => {
    const root = document.documentElement;
    root.classList.remove('t-light', 't-dark');
    root.classList.add(scheme === 'dark' ? 't-dark' : 't-light');
    root.style.colorScheme = scheme;
  }, [scheme]);
}
