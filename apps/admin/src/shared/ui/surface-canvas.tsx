import type { ReactNode } from 'react';

/**
 * The page background of pages made of cards (design README §4). It fills the main area and scrolls;
 * content sits in `surface-card` boxes, and shared cards and lists switch to that surface inside it.
 */
export function SurfaceCanvas({ children }: { children: ReactNode }) {
  return (
    <div className="surface-canvas bg-canvas h-full scroll-pt-16 scroll-pb-24 overflow-y-auto">
      {children}
    </div>
  );
}
