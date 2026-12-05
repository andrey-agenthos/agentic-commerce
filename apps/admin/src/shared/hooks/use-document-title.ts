import { useEffect } from 'react';

/** Synchronizes `document.title` with the page (an effect for a DOM API, FE allowed use). */
export function useDocumentTitle(title: string): void {
  useEffect(() => {
    document.title = title;
  }, [title]);
}
