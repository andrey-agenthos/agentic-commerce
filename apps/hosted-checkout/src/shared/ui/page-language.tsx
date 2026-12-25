'use client';

import { useEffect } from 'react';

/**
 * Sets the document's language (WCAG 3.1.1). The root layout renders `<html>` before the
 * checkout, and with it the shopper's locale, is read; the page's own wrapper carries `lang` too.
 */
export function PageLanguage({ locale }: { locale: string }) {
  useEffect(() => {
    document.documentElement.lang = locale;
  }, [locale]);
  return null;
}
