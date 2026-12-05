import { createHash } from 'node:crypto';
import type { PlaceholderSpec } from './types.js';

/**
 * `ui_message.source_hash` (F26 §5.3): sha256 over the normalized source text and the placeholder
 * names and types, so a wording or argument change marks translations outdated while a changed
 * example or description does not. Normalization: NFC, `\r\n` to `\n`, outer whitespace trimmed.
 */
export function sourceHash(source: string, placeholders: readonly PlaceholderSpec[]): string {
  const normalized = source.normalize('NFC').replaceAll('\r\n', '\n').trim();
  const args = [...placeholders]
    .map((p) => ({ name: p.name, type: p.type }))
    .sort((a, b) => a.name.localeCompare(b.name, 'en'));
  return createHash('sha256')
    .update(JSON.stringify([normalized, args]))
    .digest('hex');
}
