import { useSyncExternalStore } from 'react';

export type ThemePreference = 'system' | 'light' | 'dark';

const KEY = 'ui.theme';
const listeners = new Set<() => void>();

function read(): ThemePreference {
  const value = window.localStorage.getItem(KEY);
  return value === 'light' || value === 'dark' ? value : 'system';
}

function subscribe(onChange: () => void): () => void {
  listeners.add(onChange);
  window.addEventListener('storage', onChange);
  return () => {
    listeners.delete(onChange);
    window.removeEventListener('storage', onChange);
  };
}

/**
 * The chosen theme: system, light or dark (F25 `ui.theme`). Kept in localStorage until the user
 * preference store of F25.5 takes it over; an external store, read with useSyncExternalStore (FE-25).
 */
export function useThemePreference(): [ThemePreference, (next: ThemePreference) => void] {
  const preference = useSyncExternalStore(subscribe, read, () => 'system' as const);
  return [
    preference,
    (next) => {
      if (next === 'system') window.localStorage.removeItem(KEY);
      else window.localStorage.setItem(KEY, next);
      listeners.forEach((listener) => {
        listener();
      });
    },
  ];
}
