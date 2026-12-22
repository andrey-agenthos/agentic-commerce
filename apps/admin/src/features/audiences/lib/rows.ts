import {
  AudienceNodeSchema,
  phraseByKey,
  writeAudience,
  type AudienceDefinition,
  type AudienceRow,
  type Phrase,
  type SlotValue,
} from '@commerce/contracts';

export type RowDefaults = { currency: string; language: string };

/** A new sentence with its starting slot values; empty fields are filled in by the merchant. */
export function newRow(phrase: Phrase, defaults: RowDefaults): AudienceRow {
  const values: Record<string, SlotValue> = {};
  for (const [name, slot] of Object.entries(phrase.slots)) {
    switch (slot.type) {
      case 'integer':
        values[name] = slot.default;
        break;
      case 'money':
        values[name] = { amount: '', currency: defaults.currency };
        break;
      case 'purchase_target':
        values[name] = { kind: 'product', id: '' };
        break;
      case 'place':
        values[name] = { field: 'city', value: '' };
        break;
      case 'language':
        values[name] = defaults.language;
        break;
      case 'customer_group':
      case 'tag':
        values[name] = '';
        break;
    }
  }
  return { kind: 'phrase', phrase: phrase.key, values };
}

/** True when every field of the sentence holds a value the rule can be written from. */
export function isComplete(row: AudienceRow): boolean {
  if (row.kind === 'custom') return true;
  const phrase = phraseByKey(row.phrase);
  if (!phrase) return false;
  const node = AudienceNodeSchema.safeParse(phrase.compile(row.values));
  return node.success && phrase.match(node.data) !== null;
}

/** The rule of the complete rows: what the live count is taken of. */
export function definitionOf(match: 'all' | 'any', rows: AudienceRow[]): AudienceDefinition {
  return writeAudience(match, rows.filter(isComplete));
}

/** The sentence with its fields left open, as a menu entry. */
export function blanks(slots: Readonly<Record<string, { type: string }>>) {
  return Object.fromEntries(
    Object.entries(slots).flatMap(([name, slot]) =>
      slot.type === 'integer'
        ? [
            [name, '…'],
            [`${name}_count`, 2],
          ]
        : [[name, '…']],
    ),
  ) as Record<string, string | number>;
}
