// Browser-safe surface: declaration API, key rules, namespace registry and shared types.
// Node tooling (extractor, validator, repository check) is in `@commerce/messages/tooling`,
// the ESLint plugin in `@commerce/messages/eslint`.
export { defineMessage, messageKey } from './define.js';
export { MESSAGE_KEY_PATTERN, keyFormatProblem, namespaceOf } from './key.js';
export {
  bannedWordsIn,
  NAMESPACES,
  NAMESPACE_LOADS,
  NAMESPACE_SURFACES,
  isRegisteredNamespace,
  type NamespaceDefinition,
  type NamespaceLoad,
  type NamespaceSurface,
} from './namespaces.js';
export {
  ALLOWED_TAGS,
  OVERRIDE_SCOPES,
  PLACEHOLDER_TYPES,
  UI_ELEMENTS,
  type AllowedTag,
  type MessageDefinition,
  type MessageDescriptor,
  type OverrideScope,
  type PlaceholderSpec,
  type PlaceholderType,
  type UiElement,
} from './types.js';
