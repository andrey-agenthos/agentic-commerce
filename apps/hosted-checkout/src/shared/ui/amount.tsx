'use client';

import { useState } from 'react';

/** A sum that is marked for a moment when it changes (§8.4.1), not when the page opens. */
export function Amount({ value }: { value: string }) {
  const [shown, setShown] = useState({ value, changes: 0 });
  if (shown.value !== value) setShown({ value, changes: shown.changes + 1 });
  // A new key starts the animation again.
  return (
    <span
      key={shown.changes}
      className={shown.changes === 0 ? 'hc-amount' : 'hc-amount hc-changed'}
    >
      {value}
    </span>
  );
}
