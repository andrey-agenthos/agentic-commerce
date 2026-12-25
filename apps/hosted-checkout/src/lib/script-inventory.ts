// F30 §14, PCI DSS 4.0.1 req. 6.4.3: every script the checkout pages may load, with the reason it
// is there. `pnpm check:scripts` (CI) opens the built pages and fails on a script that is not
// listed. A PSP script (card fields, wallets) gets its own entry in the slice that adds it, with
// its integrity hash where the PSP supports one.

export type ScriptEntry = {
  id: string;
  /** The start of the script's URL, or `inline` for one written into the page. */
  source: string;
  purpose: string;
  /** What makes sure it is the script we published. */
  integrity: string;
};

export const SCRIPT_INVENTORY: readonly ScriptEntry[] = [
  {
    id: 'app',
    source: '/_next/static/',
    purpose: 'React, the Next.js runtime and the code of the checkout page itself.',
    integrity: 'Built from this repository, served from the page origin, nonce of the request.',
  },
  {
    id: 'app-data',
    source: 'inline',
    purpose: 'The server-rendered data of the page, which Next.js writes for React to start from.',
    integrity: 'Nonce of the request.',
  },
];

/** The entry a script belongs to; null for one outside the inventory. */
export function inventoryEntry(src: string | null): ScriptEntry | null {
  return (
    SCRIPT_INVENTORY.find((entry) =>
      src === null ? entry.source === 'inline' : src.startsWith(entry.source),
    ) ?? null
  );
}
