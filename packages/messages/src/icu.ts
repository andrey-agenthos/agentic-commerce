import {
  TYPE,
  parse,
  type MessageFormatElement,
  type PluralElement,
} from '@formatjs/icu-messageformat-parser';

export type ArgKind =
  'argument' | 'number' | 'date' | 'time' | 'select' | 'plural' | 'selectordinal';

export interface IcuArg {
  readonly name: string;
  readonly kind: ArgKind;
}

export interface IcuPlural {
  readonly name: string;
  readonly ordinal: boolean;
  /** Category selectors (`one`, `few` …); explicit `=n` selectors are not listed. */
  readonly categories: readonly string[];
  readonly hasOther: boolean;
}

export interface IcuAnalysis {
  readonly ast: MessageFormatElement[];
  readonly args: readonly IcuArg[];
  readonly plurals: readonly IcuPlural[];
  readonly tags: readonly string[];
}

export class IcuSyntaxError extends Error {
  constructor(
    message: string,
    /** Zero-based offset into the text. */
    readonly position: number,
  ) {
    super(message);
    this.name = 'IcuSyntaxError';
  }
}

/** The ICU subset of F26 §8.3: no `choice`; tags are parsed, skeletons are checked. */
export function parseIcu(text: string): MessageFormatElement[] {
  try {
    return parse(text, {
      captureLocation: true,
      requiresOtherClause: false,
      shouldParseSkeletons: true,
    });
  } catch (error) {
    const e = error as { originalMessage?: string; location?: { start: { offset: number } } };
    throw new IcuSyntaxError(
      e.originalMessage ?? (error instanceof Error ? error.message : String(error)),
      e.location?.start.offset ?? 0,
    );
  }
}

const SELF_CLOSING_TAG = /<([A-Za-z][\w-]*)\s*\/>/g;

export function analyzeIcu(text: string): IcuAnalysis {
  const ast = parseIcu(text);
  const args = new Map<string, ArgKind>();
  const plurals: IcuPlural[] = [];
  const tags = new Set<string>();

  const addArg = (name: string, kind: ArgKind) => {
    // A name used twice keeps its most specific kind, so `{n}` next to `{n, plural, …}` is a plural.
    const known = args.get(name);
    if (known === undefined || known === 'argument') args.set(name, kind);
  };

  const walk = (elements: readonly MessageFormatElement[]) => {
    for (const el of elements) {
      switch (el.type) {
        case TYPE.literal:
          for (const m of el.value.matchAll(SELF_CLOSING_TAG)) tags.add(m[1] ?? '');
          break;
        case TYPE.argument:
          addArg(el.value, 'argument');
          break;
        case TYPE.number:
          addArg(el.value, 'number');
          break;
        case TYPE.date:
          addArg(el.value, 'date');
          break;
        case TYPE.time:
          addArg(el.value, 'time');
          break;
        case TYPE.select:
          addArg(el.value, 'select');
          for (const option of Object.values(el.options)) walk(option.value);
          break;
        case TYPE.plural: {
          const ordinal = el.pluralType === 'ordinal';
          addArg(el.value, ordinal ? 'selectordinal' : 'plural');
          plurals.push(describePlural(el, ordinal));
          for (const option of Object.values(el.options)) walk(option.value);
          break;
        }
        case TYPE.tag:
          tags.add(el.value);
          walk(el.children);
          break;
        case TYPE.pound:
          break;
      }
    }
  };
  walk(ast);

  return {
    ast,
    args: [...args].map(([name, kind]) => ({ name, kind })),
    plurals,
    tags: [...tags],
  };
}

function describePlural(el: PluralElement, ordinal: boolean): IcuPlural {
  const selectors = Object.keys(el.options);
  return {
    name: el.value,
    ordinal,
    categories: selectors.filter((s) => !s.startsWith('=')),
    hasOther: selectors.includes('other'),
  };
}
