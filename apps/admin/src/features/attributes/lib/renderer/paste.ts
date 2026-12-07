import type { Attribute } from '@commerce/contracts';
import type { AttributeDraft, ChoiceRef } from './value';

/** A choice the paste can match, by name or slug. */
export type PasteChoice = ChoiceRef & { slug: string | null };

export type PasteResult =
  | { ok: true; draft: AttributeDraft }
  | { ok: false; reason: 'unresolved' | 'invalid'; text: string };

const TRUE_WORDS = ['yes', 'true', '1', 'y', 'on'];
const FALSE_WORDS = ['no', 'false', '0', 'n', 'off'];

/**
 * Compact (datagrid) paste (§12.4.4): predefined values resolve by name or slug (multi:
 * comma-separated), numbers parse with either decimal separator, booleans take yes/no/true/false/1/0
 * and the localized words passed in `booleanWords`. Anything else is a text value.
 */
export function resolvePaste(
  attribute: Attribute,
  raw: string,
  choices: readonly PasteChoice[],
  booleanWords: { yes: string; no: string },
): PasteResult {
  const text = raw.trim();
  const type = attribute.input_type;
  if (type === 'dropdown' || type === 'swatch' || type === 'multiselect') {
    const parts = type === 'multiselect' ? text.split(',').map((part) => part.trim()) : [text];
    const values: ChoiceRef[] = [];
    for (const part of parts.filter((item) => item !== '')) {
      const lower = part.toLowerCase();
      const found = choices.find(
        (choice) => choice.name.toLowerCase() === lower || choice.slug === lower,
      );
      if (!found) return { ok: false, reason: 'unresolved', text: part };
      values.push({ id: found.id, name: found.name, hex: found.hex ?? null });
    }
    return { ok: true, draft: { kind: 'choice', values } };
  }
  if (type === 'boolean') {
    const lower = text.toLowerCase();
    if (text === '') return { ok: true, draft: { kind: 'boolean', value: null } };
    if (TRUE_WORDS.includes(lower) || lower === booleanWords.yes.toLowerCase()) {
      return { ok: true, draft: { kind: 'boolean', value: true } };
    }
    if (FALSE_WORDS.includes(lower) || lower === booleanWords.no.toLowerCase()) {
      return { ok: true, draft: { kind: 'boolean', value: false } };
    }
    return { ok: false, reason: 'invalid', text };
  }
  if (type === 'numeric') {
    const normalized = text.replace(/\s/g, '').replace(',', '.');
    if (normalized !== '' && !/^-?\d+(\.\d+)?$/.test(normalized)) {
      return { ok: false, reason: 'invalid', text };
    }
    return { ok: true, draft: { kind: 'numeric', value: normalized, unit: attribute.unit } };
  }
  if (
    type === 'plain_text' ||
    type === 'url' ||
    type === 'email' ||
    type === 'date' ||
    type === 'date_time'
  ) {
    return { ok: true, draft: { kind: 'text', value: text } };
  }
  return { ok: false, reason: 'invalid', text };
}
