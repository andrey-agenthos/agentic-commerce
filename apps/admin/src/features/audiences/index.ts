// The public surface of the audiences feature (F19 §12.5, §12.6, FE-02).
export { AudiencesTab } from './components/audiences-tab';
export { audienceMessages } from './lib/messages';
export { segmentsQuery } from './api/queries';
// The sentences are shared with the *Check* step of an automation (F19 §8.20.3).
export { PhraseSentence, type SlotContext } from './components/phrase-row';
export { blanks, isComplete, newRow } from './lib/rows';
