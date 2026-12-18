import { fold } from './engine/analyzers.js';

// F22 BR-F22-022 default stop words by language: function words that carry no product meaning.
// `stop_words.<locale>.use_default` turns the list on for a locale; `add` / `remove` adjust it.

/** Bosnian, Croatian and Serbian share their function words. */
const SOUTH_SLAVIC = 'i u na za od do je se sa s ili a ali po iz o kod bez pa te'.split(' ');

const DEFAULTS: Record<string, readonly string[]> = {
  bs: SOUTH_SLAVIC,
  hr: SOUTH_SLAVIC,
  sr: SOUTH_SLAVIC,
  en: ['the', 'a', 'an', 'and', 'or', 'of', 'for', 'in', 'on', 'with', 'to', 'at', 'by', 'from'],
  de: ['der', 'die', 'das', 'und', 'oder', 'mit', 'für', 'von', 'zu', 'im', 'in', 'ein', 'eine'],
  pl: ['i', 'w', 'z', 'na', 'do', 'dla', 'o', 'a', 'oraz', 'lub', 'ze', 'od'],
  cs: ['a', 'i', 'v', 've', 'z', 'ze', 'na', 'do', 'pro', 'o', 's', 'se', 'nebo', 'od'],
};

type StopWordSettings = Record<string, { use_default: boolean; add: string[]; remove: string[] }>;

/** The folded stop words of a locale: its own entry, else its language's, else the defaults. */
export function stopWordsFor(locale: string, settings: StopWordSettings): Set<string> {
  const language = locale.toLowerCase().split('-')[0] ?? locale;
  const own =
    Object.entries(settings).find(([key]) => key.toLowerCase() === locale.toLowerCase())?.[1] ??
    Object.entries(settings).find(([key]) => key.toLowerCase() === language)?.[1];
  const useDefault = own?.use_default ?? true;
  const out = new Set((useDefault ? (DEFAULTS[language] ?? []) : []).map(fold));
  for (const word of own?.add ?? []) out.add(fold(word));
  for (const word of own?.remove ?? []) out.delete(fold(word));
  return out;
}
