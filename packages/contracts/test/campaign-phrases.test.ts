import { describe, expect, it } from 'vitest';
import {
  AudienceDefinitionSchema,
  DROP_REASON_TEXTS,
  MESSAGE_DROP_REASON_VALUES,
  PHRASES,
  describeNode,
  readAudience,
  writeAudience,
  type AudienceDefinition,
  type AudienceNode,
  type SlotDefinition,
  type SlotValue,
} from '../src/index.js';

// F19 §8.20 (slice F19.34), the contract tests of §8.20.6.

function example(slot: SlotDefinition): SlotValue {
  switch (slot.type) {
    case 'integer':
      return slot.default;
    case 'money':
      return { amount: '500.00', currency: 'BAM' };
    case 'purchase_target':
      return { kind: 'category', id: 'cat_1' };
    case 'place':
      return { field: 'city', value: 'Banja Luka' };
    case 'language':
      return 'bs';
    case 'tag':
      return 'vip';
    case 'customer_group':
      return 'cgr_1';
  }
}
const valuesOf = (phrase: (typeof PHRASES)[number]) =>
  Object.fromEntries(Object.entries(phrase.slots).map(([name, slot]) => [name, example(slot)]));

describe('phrase catalog', () => {
  it.each(PHRASES.map((phrase) => [phrase.key, phrase] as const))(
    '%s: match(compile(slots)) returns the same slots',
    (_key, phrase) => {
      const values = valuesOf(phrase);
      expect(phrase.match(phrase.compile(values))).toEqual(values);
    },
  );

  it('no rule matches two sentences', () => {
    for (const phrase of PHRASES) {
      const node = phrase.compile(valuesOf(phrase));
      expect(
        PHRASES.filter((other) => other.match(node) !== null).map((other) => other.key),
      ).toEqual([phrase.key]);
    }
  });

  it('keeps sentences stable through the schema of the stored rule', () => {
    for (const phrase of PHRASES) {
      const node = phrase.compile(valuesOf(phrase));
      const stored = AudienceDefinitionSchema.parse({
        version: 1,
        root: { type: 'group', op: 'and', conditions: [node] },
      });
      expect(phrase.match(stored.root.conditions[0] as AudienceNode)).not.toBeNull();
    }
  });

  it('does not read a rule that says more than the sentence', () => {
    expect(
      describeNode({
        type: 'order_aggregate',
        metric: 'orders_count',
        operator: 'gte',
        value: 0,
      }),
    ).toBeNull();
  });

  it('AC-F19-90: a rule made through the API is a custom rule and survives a save', () => {
    const custom: AudienceNode = {
      type: 'order_aggregate',
      metric: 'aov',
      operator: 'gt',
      value: { amount: '150.00', currency: 'BAM' },
    };
    const stored: AudienceDefinition = {
      version: 1,
      root: {
        type: 'group',
        op: 'or',
        conditions: [
          custom,
          { type: 'order_aggregate', metric: 'orders_count', operator: 'eq', value: 0 },
        ],
      },
    };
    const read = readAudience(stored);
    expect(read.rows.map((row) => row.kind)).toEqual(['custom', 'phrase']);
    const saved = writeAudience('all', [
      ...read.rows,
      { kind: 'phrase', phrase: 'orders.at_least', values: { count: 3 } },
    ]);
    expect(saved.root.conditions[0]).toEqual(custom);
    expect(saved.root.conditions).toHaveLength(3);
  });

  it('has a text for every reason an email is not sent', () => {
    expect(Object.keys(DROP_REASON_TEXTS).sort()).toEqual([...MESSAGE_DROP_REASON_VALUES].sort());
  });
});
