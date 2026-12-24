import type { ReactNode } from 'react';

/** Key names are symbols, not words: they are not translated. */
export const KEY_PALETTE = '⌘K';
export const KEY_SAVE = '⌘S';
export const KEY_SEARCH = '/';

/** A key hint such as ⌘K or `/`. */
export function Kbd({ children }: { children: ReactNode }) {
  return (
    <kbd className="border-border bg-subtle text-muted-fg rounded-sm border px-1 font-mono text-[11px]">
      {children}
    </kbd>
  );
}
