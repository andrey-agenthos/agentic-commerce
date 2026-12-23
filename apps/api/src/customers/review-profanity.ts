// F14 §8.13 step 2 (slice F14.13): the built-in profanity dictionaries per base locale and the
// leetspeak variants of a word. Words are stored folded (lower case, no accents) and are matched
// as whole words, so a dictionary entry never matches inside a longer harmless word. The lists hold
// vulgarities and slurs only, never words of an honest complaint ("prevara", "smeće", "scam"): a
// bad review must not be held for being bad. The merchant
// extends a dictionary with `profanity_custom_words` and lifts entries with `profanity_allow_words`.

/** Bosnian, Croatian and Serbian share one list: reviews mix the three freely. */
const BCS = [
  'jebem',
  'jebi',
  'jebiga',
  'jebo',
  'jebote',
  'jebeni',
  'jebena',
  'jebeno',
  'zajebano',
  'zajebali',
  'pizda',
  'pizdu',
  'pizdo',
  'picku',
  'picka',
  'kurac',
  'kurca',
  'kurcu',
  'kurcina',
  'govno',
  'govna',
  'govnar',
  'govnari',
  'sranje',
  'sranja',
  'seronja',
  'kreten',
  'kretenu',
  'kreteni',
  'debil',
  'debilu',
  'debili',
  'idiot',
  'idioti',
  'idiote',
  'kurva',
  'kurve',
  'kurvo',
  'drolja',
  'peder',
  'pederi',
  // Cyrillic forms of the most common ones (folded: lower case, no accents).
  'јебем',
  'јеби',
  'пизда',
  'курац',
  'говно',
  'срање',
  'кретен',
  'дебил',
  'курва',
];

const EN = [
  'fuck',
  'fucking',
  'fucked',
  'fucker',
  'motherfucker',
  'shit',
  'shitty',
  'bullshit',
  'bitch',
  'bastard',
  'asshole',
  'dick',
  'cunt',
  'idiot',
  'idiots',
  'moron',
  'retard',
  'retarded',
  'whore',
  'slut',
];

const DE = [
  'scheisse',
  'scheiss',
  'arschloch',
  'arsch',
  'fotze',
  'hurensohn',
  'wichser',
  'idiot',
  'idioten',
];

const DICTIONARIES: Readonly<Record<string, readonly string[]>> = {
  bs: BCS,
  hr: BCS,
  sr: BCS,
  cnr: BCS,
  en: EN,
  de: DE,
};

/** The built-in dictionary of a locale (`bs-BA` → `bs`); English for a locale without one. */
export function builtinProfanity(locale: string): readonly string[] {
  const base = locale.toLowerCase().split(/[-_]/)[0] ?? '';
  return DICTIONARIES[base] ?? EN;
}

const LEET: Readonly<Record<string, string>> = {
  '0': 'o',
  '1': 'i',
  '3': 'e',
  '4': 'a',
  '5': 's',
  '7': 't',
  '8': 'b',
  '@': 'a',
  $: 's',
  '!': 'i',
  '|': 'i',
};

const unaccent = (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '');
/** Lower case without accents: `Šećer` → `secer` (đ has no decomposition, so it is mapped). */
export const fold = (word: string) => unaccent(word.toLowerCase()).replace(/đ/g, 'dj');

/**
 * The words of a text with their leetspeak variants (§8.13 `leetspeak_variants`): each
 * whitespace-separated token as written, with leet characters read as letters (`sh1t` → `shit`,
 * `@ss` → `ass`), with separators dropped (`f.u.c.k` → `fuck`) and with letter runs collapsed
 * (`fuuuck` → `fuck`). Every variant is folded.
 */
export function wordVariants(text: string): Set<string> {
  const variants = new Set<string>();
  for (const token of fold(text).split(/\s+/u)) {
    if (token === '') continue;
    for (const part of token.split(/[^\p{L}\p{N}]+/u)) if (part !== '') variants.add(part);
    // Punctuation around the word is not leetspeak: `shit!` is not `shiti`.
    const core = token.replace(/^[^\p{L}\p{N}@$]+|[^\p{L}\p{N}]+$/gu, '');
    const leet = core.replace(/[0134578@$!|]/g, (char) => LEET[char] ?? char);
    const letters = leet.replace(/[^\p{L}]+/gu, '');
    if (letters.length >= 3) {
      variants.add(letters);
      variants.add(letters.replace(/(\p{L})\1+/gu, '$1'));
    }
  }
  return variants;
}
