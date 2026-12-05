import { describe, expect, it } from 'vitest';
import { defineMessage, formatMessage } from '../../src/shared/i18n';

describe('formatMessage', () => {
  const message = defineMessage({ key: 'test.greeting', source: 'Hello {name}, {name}!' });

  it('fills placeholders', () => {
    expect(formatMessage(message, { name: 'Ana' })).toBe('Hello Ana, Ana!');
  });

  it('leaves a missing placeholder visible', () => {
    expect(formatMessage(message)).toBe('Hello {name}, {name}!');
  });
});
