import { TYPE, parse, type MessageFormatElement } from '@formatjs/icu-messageformat-parser';
import { printAST } from '@formatjs/icu-messageformat-parser/printer.js';

/** F26 §8.7. The pseudo-locale codes seeded with the registry. */
export const PSEUDO_ACCENTED = 'en-XA';
export const PSEUDO_RTL = 'ar-XB';

const ACCENTS: Readonly<Record<string, string>> = {
  a: 'á',
  b: 'ƀ',
  c: 'ç',
  d: 'ð',
  e: 'é',
  f: 'ƒ',
  g: 'ĝ',
  h: 'ĥ',
  i: 'í',
  j: 'ĵ',
  k: 'ķ',
  l: 'ļ',
  m: 'ɱ',
  n: 'ñ',
  o: 'ó',
  p: 'þ',
  q: 'ǫ',
  r: 'ŕ',
  s: 'š',
  t: 'ţ',
  u: 'ú',
  v: 'ṽ',
  w: 'ŵ',
  x: 'ẋ',
  y: 'ý',
  z: 'ž',
  A: 'Á',
  B: 'Ɓ',
  C: 'Ç',
  D: 'Ð',
  E: 'É',
  F: 'Ƒ',
  G: 'Ĝ',
  H: 'Ĥ',
  I: 'Í',
  J: 'Ĵ',
  K: 'Ķ',
  L: 'Ļ',
  M: 'Ṁ',
  N: 'Ñ',
  O: 'Ó',
  P: 'Þ',
  Q: 'Ǫ',
  R: 'Ŕ',
  S: 'Š',
  T: 'Ţ',
  U: 'Ú',
  V: 'Ṽ',
  W: 'Ŵ',
  X: 'Ẋ',
  Y: 'Ý',
  Z: 'Ž',
};

const accent = (text: string): string => Array.from(text, (c) => ACCENTS[c] ?? c).join('');

/** Applies `fn` to every literal of the message; placeholders, tags and plural structure stay. */
function mapLiterals(
  ast: MessageFormatElement[],
  fn: (text: string) => string,
): MessageFormatElement[] {
  return ast.map((element): MessageFormatElement => {
    if (element.type === TYPE.literal) return { ...element, value: fn(element.value) };
    if (element.type === TYPE.tag) {
      return { ...element, children: mapLiterals(element.children, fn) };
    }
    if (element.type === TYPE.plural)
      return { ...element, options: mapOptions(element.options, fn) };
    if (element.type === TYPE.select)
      return { ...element, options: mapOptions(element.options, fn) };
    return element;
  });
}

type Options = Record<string, { value: MessageFormatElement[] }>;
function mapOptions(options: Options, fn: (text: string) => string): Options {
  return Object.fromEntries(
    Object.entries(options).map(([selector, option]) => [
      selector,
      { ...option, value: mapLiterals(option.value, fn) },
    ]),
  );
}

function literalLength(ast: MessageFormatElement[]): number {
  let total = 0;
  for (const element of ast) {
    if (element.type === TYPE.literal) total += Array.from(element.value).length;
    else if (element.type === TYPE.tag) total += literalLength(element.children);
    else if (element.type === TYPE.plural || element.type === TYPE.select) {
      // The longest branch is what grows the message the most.
      total += Math.max(0, ...Object.values(element.options).map((o) => literalLength(o.value)));
    }
  }
  return total;
}

/**
 * `en-XA`: accented look-alikes, 35 % longer (at least two characters of `~`), wrapped in `［ … ］`
 * so truncation and concatenation show. The ICU structure and every placeholder are untouched.
 */
export function pseudoAccented(text: string): string {
  const ast = parse(text, { requiresOtherClause: false, shouldParseSkeletons: true });
  const padding = '~'.repeat(Math.max(2, Math.ceil(literalLength(ast) * 0.35)));
  // The printer ships its own copy of the AST types; the two are structurally the same.
  const printable = mapLiterals(ast, accent) as unknown as Parameters<typeof printAST>[0];
  return `［${printAST(printable)}${padding}］`;
}

/** `ar-XB`: the text wrapped in RLO … PDF, which forces right-to-left runs and reveals layout bugs. */
export function pseudoRtl(text: string): string {
  return `\u202E${text}\u202C`;
}

export function pseudoLocalize(locale: string, text: string): string {
  if (locale === PSEUDO_ACCENTED) return pseudoAccented(text);
  if (locale === PSEUDO_RTL) return pseudoRtl(text);
  throw new Error(`"${locale}" is not a pseudo-locale.`);
}
