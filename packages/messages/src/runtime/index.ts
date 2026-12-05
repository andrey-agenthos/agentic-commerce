// Browser-safe runtime: rendering ICU messages and the formatting library (F26 §6.4, §8.4).
// Used by the API (error envelope, emails, `ui_i18n.render`) and by the dashboard runtime.
export * from './format.js';
export {
  MAX_MESSAGE_REF_DEPTH,
  enumLabelKey,
  isDeferredParam,
  type DeferredMessage,
  type DeferredParam,
  type DeferredParams,
  type MessageParams,
  type PlainParam,
} from './params.js';
export {
  RenderError,
  Translator,
  type MessageLookup,
  type TagRenderer,
  type TagRenderers,
  type TranslatorOptions,
} from './translator.js';
