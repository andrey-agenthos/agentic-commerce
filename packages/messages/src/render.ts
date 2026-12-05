import { TYPE, type MessageFormatElement } from '@formatjs/icu-messageformat-parser';

export type ExampleValues = Readonly<Record<string, string | number>>;

/**
 * Renders a parsed message with example values, only to measure its length (`max_length`, §8.3).
 * Tags render their children; `#` renders the plural number. Missing values render as the name.
 */
export function renderForLength(
  elements: readonly MessageFormatElement[],
  values: ExampleValues,
  locale: string,
  pound?: number,
): string {
  let out = '';
  for (const el of elements) {
    switch (el.type) {
      case TYPE.literal:
        out += el.value;
        break;
      case TYPE.argument:
        out += String(values[el.value] ?? el.value);
        break;
      case TYPE.number:
        out += formatNumber(values[el.value], locale, el.value);
        break;
      case TYPE.date:
      case TYPE.time:
        out += formatDate(values[el.value], locale, el.value, el.type === TYPE.date);
        break;
      case TYPE.select: {
        const chosen = el.options[String(values[el.value])] ?? el.options['other'];
        if (chosen) out += renderForLength(chosen.value, values, locale, pound);
        break;
      }
      case TYPE.plural: {
        const raw = values[el.value];
        const n = typeof raw === 'number' ? raw : Number(raw);
        const count = Number.isFinite(n) ? n : 1;
        const category = new Intl.PluralRules(locale, {
          type: el.pluralType === 'ordinal' ? 'ordinal' : 'cardinal',
        }).select(count - el.offset);
        const chosen =
          el.options[`=${String(count)}`] ?? el.options[category] ?? el.options['other'];
        if (chosen) out += renderForLength(chosen.value, values, locale, count - el.offset);
        break;
      }
      case TYPE.pound:
        out += new Intl.NumberFormat(locale).format(pound ?? 0);
        break;
      case TYPE.tag:
        out += renderForLength(el.children, values, locale, pound);
        break;
    }
  }
  return out;
}

function formatNumber(value: string | number | undefined, locale: string, name: string): string {
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? new Intl.NumberFormat(locale).format(n) : name;
}

function formatDate(
  value: string | number | undefined,
  locale: string,
  name: string,
  isDate: boolean,
): string {
  const d = new Date(value ?? Number.NaN);
  if (Number.isNaN(d.getTime())) return name;
  return new Intl.DateTimeFormat(
    locale,
    isDate ? { dateStyle: 'medium' } : { timeStyle: 'short' },
  ).format(d);
}

/** Length in code points, which is what `max_length` counts. */
export function textLength(text: string): number {
  return Array.from(text).length;
}
